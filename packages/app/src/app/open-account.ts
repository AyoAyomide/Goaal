// The first time that the goals of someone who signed in open in this browser. The goals that they made here as a guest go
// to Drafts in their account, before anything else is asked of the server. Until that worked, the guest and their token stay.
import { cloudUrl, forgetGuest, guestCopies, guestToken, PLACE_HEADER, workspaceCopies } from '../local-api.ts';
import { readSyncCache, SYNC_NAME } from '../workspace-sync.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';
import type { Place } from './access.ts';
import { addChanges } from './copies.ts';
import { reactive } from 'vue';
import { alone, personFetch, readSession, removeSession, revoke, updateSession } from './session.ts';
import { reopen, show, signIn } from './sign-in.ts';

export interface AccountWorkspace { id: string; name: string; role: string }

export const opening = reactive({
  // Whether there are goals of a guest to keep.
  guest: false,
  // full: the account has no room for them. gone: the server does not have the guest's goals anymore.
  reason: '' as '' | 'full' | 'gone' | 'offline' | 'failed',
});

const WAIT = 20_000;

const ask = (id: string, path: string, init: RequestInit = {}): Promise<Response> =>
  personFetch(id, cloudUrl + path, { cache: 'no-store', signal: AbortSignal.timeout(WAIT), ...init });

// Under its new name, also when the browser has no room for both at once.
function rename(from: string, to: string): void {
  const value = localStorage.getItem(from);
  if (value === null) return;
  localStorage.removeItem(from);
  try { localStorage.setItem(to, value); } catch (error) {
    localStorage.setItem(from, value);
    throw error;
  }
}

// The guest's copy can have changes that the server did not get yet, so it goes along.
function moveCopies(from: string, to: string): void {
  for (const key of Object.keys(localStorage)) if (key.startsWith(from)) rename(key, to + key.slice(from.length));
}

// The goals of the guest are in Drafts now, next to those that were there. What the server did not get yet is only in this
// browser: it goes to Drafts too, as changes to the goals of the guest there. The rest of the guest's copy can go.
async function addUnsaved(id: string, from: string, drafts: string): Promise<boolean> {
  const copy = readSyncCache(localStorage.getItem(from + SYNC_NAME));
  if (!copy?.local?.tabs || copy.baseIsLocal) return true;
  const response = await ask(id, '/api/workspace', { headers: { [PLACE_HEADER]: drafts } });
  if (!response.ok) return false;
  const { workspace } = await response.json() as { workspace?: Workspace | null };
  addChanges(workspaceCopies(id, drafts) + SYNC_NAME, copy.base, copy.local, new Set(workspace?.tabs.map(tab => tab.id)));
  return true;
}

// Which place Drafts is, and every place of this person. An older server only has a list of workspaces.
async function readPlaces(id: string, before: string): Promise<{ drafts: string; ids: string[] } | null> {
  const response = await ask(id, '/api/workspaces');
  if (response.ok) {
    const { workspaces } = await response.json() as { workspaces: Place[] };
    const drafts = workspaces.find(({ kind, role }) => kind === 'drafts' && role === 'owner')?.id;
    return drafts ? { drafts, ids: workspaces.map(place => place.id) } : null;
  }
  if (response.status !== 404) return null;
  const account = await ask(id, '/api/account');
  const { workspaces = [] } = await account.json().catch(() => ({})) as { workspaces?: AccountWorkspace[] };
  const ids = workspaces.map(place => place.id);
  const drafts = ids.includes(before) ? before : ids[0];
  return account.ok && drafts ? { drafts, ids } : null;
}

function stop(reason: typeof opening.reason): void {
  opening.reason = reason;
  show('not-kept');
}

async function open(): Promise<void> {
  const session = readSession();
  // Another tab did it, or signed out.
  if (!session || session.ended || (session.workspace && (!guestToken() || session.guestLater))) return reopen();
  const { id } = session.user;
  const token = session.guestLater ? '' : guestToken();
  let isGone = false;

  if (token) {
    // Which workspace the guest has, while their token still works.
    const guest = await fetch(`${cloudUrl}/api/account`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(WAIT) });
    if (guest.ok) {
      const { workspaces } = await guest.json() as { workspaces: AccountWorkspace[] };
      await updateSession(id, { guestWorkspace: workspaces[0]?.id });
    }
    isGone = guest.status === 401;
    // Without knowing their workspace, what was not saved yet would go to the wrong one.
    if (!guest.ok && !isGone) return stop('failed');
    // It is fine to ask twice: the answer to an earlier try can be lost.
    const kept = await ask(id, '/api/guest/keep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    if (!kept.ok) {
      if (readSession()?.ended) return void await leave();
      return stop(kept.status === 413 ? 'full' : kept.status === 401 && isGone ? 'gone' : 'failed');
    }
  }

  const found = await readPlaces(id, session.workspace);
  if (readSession()?.ended) return void await leave();
  if (!found) return stop('failed');
  const { drafts, ids } = found;
  const guestWorkspace = readSession()?.guestWorkspace;
  // A new account takes over the place of the guest as it is. When the goals can't go to Drafts, it becomes one more
  // workspace, as with an older server.
  const isSame = Boolean(guestWorkspace && ids.includes(guestWorkspace));
  if (token) {
    if (isSame) moveCopies(guestCopies(token), workspaceCopies(id, guestWorkspace!));
    else if (!await addUnsaved(id, guestCopies(token), drafts)) return stop('failed');
  }
  await updateSession(id, { workspace: drafts, ...(token ? { tellGuest: !guestWorkspace || guestWorkspace === drafts ? false : isSame ? 'beside' as const : true } : {}) });
  if (token) forgetGuest();
  reopen();
}

export async function openAccount(): Promise<void> {
  opening.guest = Boolean(guestToken()) && !readSession()?.guestLater;
  signIn.busy = false;
  show('opening');
  try { await alone('goaal.open', open); } catch { stop('offline'); }
}

// Signs out again. The guest is still here, with everything.
export async function leave(): Promise<void> {
  const session = readSession();
  if (session) await revoke(await removeSession(session.user.id));
  reopen();
}

// Opens the account without the goals of the guest. They wait here until there is room, or are gone already.
export async function openWithoutGuest(): Promise<void> {
  const session = readSession();
  if (opening.reason === 'gone') forgetGuest();
  else if (session) await updateSession(session.user.id, { guestLater: true });
  await openAccount();
}

// Tries again to add the goals that wait.
export async function addGuestGoals(id: string): Promise<void> {
  await updateSession(id, { guestLater: false });
  reopen();
}
