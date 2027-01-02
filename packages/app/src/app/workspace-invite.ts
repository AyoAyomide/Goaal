// Invites to a workspace, or to someone's Drafts: https://goaal.app/#invite=<code>. The code works once, and whoever has it can join, so
// sign-in-address.ts takes it out of the address before anything else happens. This tab remembers it, also while someone
// is away to sign in. It is never in the part of an address that a server sees.
//
// StartPage.vue shows the card (InviteCard.vue): on top of the goals of someone who is signed in, or before the first page.
import { computed, reactive } from 'vue';
import { t } from '../i18n/index.ts';
import type { MessageKey } from '../i18n/index.ts';
import { cloudUrl, guestToken, person, placeUrl } from '../local-api.ts';
import type { Place } from './access.ts';
import { askPlaces, PlaceError, placeName, places, readPlaces, sayNextTime } from './places.ts';
import { next, setNext, takeWorkspaceInvite } from './sign-in-address.ts';
import { areChangesKept, flushGoalChanges, state } from './store.ts';
import { keepName, lastName } from './workspace-people.ts';

export interface InviteInfo { workspace: string; kind?: Place['kind']; from: string; read: boolean; write: boolean; expiresAt: string }

export const workspaceInvite = reactive({
  code: next().invite ?? '',
  info: null as InviteInfo | null,
  name: lastName(),
  busy: false,
  // It does not work anymore.
  over: false,
  problem: '',
});
export const hasWorkspaceInvite = computed(() => workspaceInvite.code !== '');

export const workspaceInviteLink = (code: string): string => `${new URL(import.meta.env.BASE_URL, location.origin).href}#invite=${code}`;
export function accessText({ read, write }: { read: boolean; write: boolean }): string {
  const key: MessageKey = read && write ? 'access.both' : read ? 'access.read' : write ? 'access.write' : 'access.none';
  return t(key);
}

export const invitedTo = ({ workspace, kind = 'workspace', from }: InviteInfo): string => placeName({ name: workspace, kind, owner: from });

// Who invites, and to what. Someone who is not signed in may not get an answer yet. They hear it after that.
export async function lookAtInvite(): Promise<void> {
  const { code } = workspaceInvite;
  if (!code) return;
  Object.assign(workspaceInvite, { info: null, over: false, problem: '' });
  try {
    if (person) workspaceInvite.info = await askPlaces<InviteInfo>('/api/invites/look', { method: 'POST', body: { code } });
    else if (cloudUrl) {
      const token = guestToken();
      const response = await fetch(`${cloudUrl}/api/invites/look`, {
        method: 'POST', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ code }),
      });
      const data = await response.json().catch(() => ({})) as InviteInfo & { code?: string };
      if (response.ok) workspaceInvite.info = data;
      else if (data.code === 'invite') workspaceInvite.over = true;
    }
  } catch (error) {
    if ((error as PlaceError).code === 'invite') workspaceInvite.over = true;
    else if (person) workspaceInvite.problem = (error as Error).message;
  }
}

export function closeWorkspaceInvite(): void {
  setNext({ invite: undefined });
  Object.assign(workspaceInvite, { code: '', info: null, problem: '', over: false });
}

export async function joinWorkspace(): Promise<void> {
  const { code, busy, info } = workspaceInvite;
  const name = workspaceInvite.name.trim();
  if (busy || !name || !code) return;
  Object.assign(workspaceInvite, { busy: true, problem: '' });
  const open = (id: string): void => {
    setNext({ invite: undefined });
    location.assign(placeUrl(id));
  };
  try {
    // The page closes after this. What was changed here is saved, or waits in its own copy.
    await flushGoalChanges().catch(() => {});
    if (!areChangesKept()) { workspaceInvite.problem = t('places.cannotKeep'); return; }
    const { workspace } = await askPlaces<{ workspace: Place }>('/api/invites/accept', { method: 'POST', body: { code, name } });
    keepName(name);
    open(workspace.id);
  } catch (error) {
    if ((error as PlaceError).code === 'invite') workspaceInvite.over = true;
    else if ((error as PlaceError).code === 'already') {
      await readPlaces();
      const [place, ...more] = places.list.filter(one => info && one.role === 'member' && placeName(one) === invitedTo(info));
      // With two of the same name, the person picks the right one in the menu.
      if (place && !more.length) { sayNextTime('invite.already'); open(place.id); } else {
        state.ui.notice = t('invite.already');
        closeWorkspaceInvite();
      }
    } else workspaceInvite.problem = (error as Error).message;
  } finally { workspaceInvite.busy = false; }
}

// A link that opens in a page that is open already.
export function followWorkspaceInvites(): void {
  addEventListener('hashchange', () => {
    const code = takeWorkspaceInvite();
    if (!code) return;
    workspaceInvite.code = code;
    void lookAtInvite();
  });
  void lookAtInvite();
}
