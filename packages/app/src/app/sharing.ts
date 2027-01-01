// Sharing a goal through a relay, moved from the legacy src/share-ui.ts (visuals removed).
// Talks to the local Goaal app at /api/shares; when that is unavailable (for example under
// `vite dev`) `sharing.available` is false and the share dialog shows UNAVAILABLE_TEXT.
//
// State (`sharing`, reactive):  status (last /api/shares answer), available.
// Getters: activeShare (share of the active goal, if any), syncState (header icon), shareIndicator (header pill:
//   { text, title } or null when hidden).
// Actions (all throw Error with a user-facing message; show it in the dialog's role="alert" line):
//   openShare() / openJoin()       open the 'share' / 'join' dialog (openShare also refreshes).
//   refreshSharing()               ask now (also after news, and every 5 s while the server can't give any; notices become toasts, then dismissed).
//   createShare(tabId, relay)      'Create invite link'.
//   stopShare(tabId)               'Stop sharing' (the UI asks twice: first click shows
//                                  'Click again to stop for everyone').
//   leaveShare(tabId)              'Leave' (closes the dialog).
//   joinShare(code, draft)         'Join' (closes the dialog). Old share links work too.
//   saveProfile(tabId, draft)      update your profile for one joined goal.
//   listShareMembers(tabId)        host only: who joined (members is null when the relay only counts).
//   removeShareMember(tabId, member) host only: removes one person; their copy stops syncing.
//   copyInvite(text, message) -> bool  copies; false means the UI should select the link input.
// Helpers: ago(iso), memberLabel(member), shortMemberId(id),
//   SHARE_TEXT (static copy used by the dialog).
import { memberProfile } from '../../../server/src/shared/member-profile.ts';
import type { MemberProfile } from '../../../server/src/shared/member-profile.ts';
import { apiFetch, inCloud } from '../local-api.ts';
import { canOnlyAdd, isOwner } from './access.ts';
import { news, newsOf, onNews } from '../news.ts';
import { computed, reactive } from 'vue';
import { APP_OFFLINE, isConnectionProblem, isTimeout, TOO_SLOW } from './connection-problem.ts';
import { inviteCode, isOnlineInvite, showInvite, takeInvite } from './invite.ts';
import { activeTab, closeDialog, openDialog, showToast, state } from './store.ts';
import { t } from '../i18n/index.ts';
import '../styles/share.css';

const POLL_MS = inCloud ? 10_000 : 5000;

// What /api/shares reports for one shared goal.
export interface ShareInfo {
  tabId: string;
  title?: string;
  role: 'host' | 'member';
  profile?: MemberProfile;
  memberId?: string;
  // Whether task chats are shared. Older servers leave it out.
  chats?: boolean;
  chatsTrimmed?: boolean;
  relay?: string;
  code: string;
  lastSyncAt?: string | null;
  error?: string | null;
  // The server hears about changes of the others by itself.
  live?: boolean;
  members?: { joined: number; online: number };
}

// Older members may have only a display name or member ID.
export interface ShareMember {
  memberId: string;
  joinedAt: number;
  online: boolean;
  name?: string | null;
  kind?: MemberProfile['kind'];
  providerHandle?: string;
}

// What the 'members' action answers. members is null when the relay only counts people.
export interface ShareMembers {
  tabId: string;
  joined: number;
  online: number;
  members: ShareMember[] | null;
}

interface ShareNotice {
  title?: string;
  reason: string;
}

export interface ShareStatus {
  defaultName?: string;
  // Older servers cannot share chats.
  canShareChats?: boolean;
  relay?: string | null;
  shares?: ShareInfo[];
  notices?: ShareNotice[];
}

export interface SharingState {
  status: ShareStatus | null;
  available: boolean;
  // The last check got no answer in time; `status` is from before it.
  stale: boolean;
  // The code of an invite link that was opened, for the join dialog.
  invite: string;
}

export const sharing: SharingState = reactive<SharingState>({ status: null, available: true, stale: false, invite: '' });

// Static texts of the share / join dialogs.
export const SHARE_TEXT = {
  unavailable: inCloud ? 'Could not load members. Trying again…' : 'Start Goaal on this computer to share goals.',
  get title() { return t('share.title'); },
  intro: inCloud ? 'Anyone with the link gets a synced copy of this goal.' : 'Anyone with the link gets an encrypted, synced copy of this goal.',
  relayNeeded: inCloud ? 'This server has no relay, so sharing is off.' : 'Sharing needs a relay address.',
  relayHelp: 'How to start a relay',
  relayHelpUrl: 'https://github.com/AyoAyomide/Goaal/blob/main/docs/self-hosting-relay.md',
  relayLabel: 'Relay address',
  relayPlaceholder: 'https://relay.example.com',
  get permissionsTitle() { return t('share.permissionsTitle'); },
  get inviteTitle() { return t('share.inviteTitle'); },
  get linkLabel() { return t('share.linkLabel'); },
  get create() { return t('share.create'); },
  inviteWarning: 'Anyone with this link can read and edit this goal.',
  get chats() { return t('share.chats'); },
  chatsNew: 'Include task chats and older messages.',
  chatsOn: 'Task chats are shared. Turning this off keeps old messages on member devices.',
  chatsOff: 'Task chats are private. Turning this on shares all chats for this goal.',
  chatsNoName: 'Add your name in Edit profile so posts show your name instead of an ID.',
  chatsMemberOn: 'Task chats are shared with everyone on this goal.',
  chatsMemberOff: 'Task chats are not shared.',
  chatsTrimmed: 'Only the newest chat messages are shared because the chat is too big.',
  get copy() { return t('share.copy'); },
  get copyCode() { return t('share.copyCode'); },
  get stop() { return t('share.stop'); },
  get stopArmed() { return t('share.stopArmed'); },
  memberIntro: 'Shared goal. Your changes sync with everyone on it.',
  get leave() { return t('share.leave'); },
  lastSynced: (iso: string | null | undefined) => `Last synced ${ago(iso)}`,
  offline: 'Not connected. Goaal keeps trying.',
  notConnected: 'Not connected',
  you: 'You',
  host: 'Host',
  joined: 'Joined',
  onlyYou: inCloud ? 'Not shared' : 'Only on this computer',
  get peopleTab() { return t('share.peopleTab'); },
  get chatTab() { return t('share.chatTab'); },
  get codeTab() { return t('share.codeTab'); },
  get botsTab() { return t('share.botsTab'); },
  empty: {
    chat: 'No chat apps yet (ChatGPT, Claude, etc.).',
    code: 'No coding agents yet (Claude Code, Codex, etc.).',
    bots: 'No bots yet. Always-on agents show up here once they start working.',
  },
  agentHere: inCloud ? 'yours' : 'on this computer',
  agentElsewhere: inCloud ? 'of another member' : 'on another computer',
  agentWith: (name: string) => `with ${name}`,
  hostSeesAll: 'Only the host can see all members and invite people.',
  peopleLoading: 'Loading members…',
  peopleEmpty: 'No one has joined yet.',
  peopleCountOnly: 'This relay only shows how many people joined.',
  peopleRetry: 'Try again',
  memberName: (memberId: string) => `Member ${shortMemberId(memberId)}`,
  memberIdTitle: (memberId: string) => `Member ID: ${memberId}`,
  memberOnline: 'Online now',
  memberOffline: 'Offline',
  memberJoined: (joinedAt: number) => `joined ${ago(new Date(joinedAt).toISOString())}`,
  remove: 'Remove',
  removeLabel: (name: string) => `Remove ${name}`,
  removeConfirm: (name: string) => `Remove ${name}? Their copy stops syncing. Stop and share again to make the old link stop working.`,
  removeYes: 'Yes, remove',
  removeCancel: 'Cancel',
  get joinTitle() { return t('share.joinTitle'); },
  get joinIntro() { return t('share.joinIntro'); },
  get joinLabel() { return t('share.joinLabel'); },
  joinPlaceholder: 'https://goaal.app/#join=GOAAL-…',
  get join() { return t('share.join'); },
  close: 'Close',
};

async function api<T>(body?: Record<string, unknown>): Promise<T> {
  try { return await send<T>(body); }
  catch (error) {
    // The browser's own words are "signal timed out".
    if (body && isTimeout(error)) throw new Error(`${TOO_SLOW} Your connection may be slow. Try again.`);
    if (body && error instanceof TypeError) throw new Error(`${APP_OFFLINE} Is it running?`);
    throw error;
  }
}

async function send<T>(body?: Record<string, unknown>): Promise<T> {
  const response = await apiFetch('/api/shares', body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }
    : { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  const data: T & { error?: string } = await response.json().catch(error => { if (isTimeout(error)) throw error; return {}; });
  if (!response.ok) throw new Error(data.error || `Sharing is unavailable (${response.status}).`);
  return data;
}

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return 'not yet';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return seconds < 60 ? 'just now' : seconds < 3600 ? `${Math.round(seconds / 60)} min ago` : new Date(iso).toLocaleString();
};


export const shortMemberId = (memberId: string): string => memberId.slice(0, 8);

// The name to show for a member: the name they set (trimmed, at most 60 characters), or
// "Member abcdefgh" when they set none.
export function memberLabel(member: Pick<ShareMember, 'memberId' | 'name'>): string {
  const name = typeof member.name === 'string' ? [...member.name.replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim() : '';
  return name || SHARE_TEXT.memberName(member.memberId);
}

// A goal that the server hears about is in sync for as long as the server answers this page.
export const lastSync = ({ live, error, lastSyncAt }: ShareInfo): string | null | undefined =>
  live && !error && news.open && news.heardAt > Date.parse(lastSyncAt ?? '') ? new Date(news.heardAt).toISOString() : lastSyncAt;

export function shareFor(tabId: string | undefined): ShareInfo | undefined {
  return sharing.status?.shares?.find(share => share.tabId === tabId);
}

export const activeShare = computed<ShareInfo | undefined>(() => shareFor(activeTab.value?.id));

// The header pill (#share-indicator): hidden (null) unless the active goal is shared.
export const shareIndicator = computed<{ text: string; title: string } | null>(() => {
  const share = activeShare.value;
  if (!share) return null;
  return {
    text: share.role === 'host'
      ? share.members ? `Shared · ${share.members.joined} joined · ${share.members.online} online` : 'Shared'
      : 'Shared with you',
    title: share.error && !isConnectionProblem(share.error) ? `Sync problem: ${share.error}` : `Last synced ${ago(lastSync(share))}`,
  };
});

// The header icon: null when all is well. Saving to the local app counts too, so there is one icon.
export const syncState = computed<{ state: 'syncing' | 'offline'; title: string } | null>(() => {
  const save = state.ui.saveStatus;
  const share = activeShare.value;
  if (!state.pwa.online) return { state: 'offline', title: 'Offline. Your changes are saved on this device.' };
  // No goals are kept here, so nothing is saved or loaded.
  if (canOnlyAdd.value) return null;
  if (save.state === 'offline') return { state: 'offline', title: `${APP_OFFLINE} Your changes are saved in this browser. Trying again…` };
  if (share && (sharing.stale || isConnectionProblem(share.error))) {
    return { state: 'offline', title: `Not connected to the other members. Last synced ${ago(lastSync(share))}. Trying again…` };
  }
  if (save.state === 'connecting' || save.state === 'pending' || (share && !share.lastSyncAt && !share.error)) return { state: 'syncing', title: 'Syncing…' };
  return null;
});

let askedAt = 0;
export async function refreshSharing(): Promise<void> {
  askedAt = Date.now();
  // In the workspace of someone else, only they share goals by code.
  if (!isOwner.value) { sharing.status = null; return; }
  try {
    const status = await api<ShareStatus>();
    // Servers without sharing (such as Vite) answer with the app page instead.
    if (!Array.isArray(status?.shares)) throw new Error('Sharing is unavailable.');
    sharing.status = status;
    sharing.available = true;
    sharing.stale = false;
    for (const notice of status.notices || []) showToast(`${notice.title ? `“${notice.title}”: ` : ''}${notice.reason}`);
    if (status.notices?.length) await api({ action: 'dismiss' });
  } catch (error) {
    // A slow answer does not mean that nothing is shared: keep what is shown, and ask again soon.
    if (isConnectionProblem(error) && sharing.status) { sharing.stale = true; return; }
    sharing.available = false;
    sharing.status = null;
  }
}

export function openShare(): void {
  openDialog('share');
  void refreshSharing();
}

export function openJoin(): void {
  openDialog('join');
}

export async function createShare(tabId: string, relay: string, chats: boolean): Promise<void> {
  await api({ action: 'create', tabId, relay, chats });
  await refreshSharing();
}

export async function setShareChats(tabId: string, on: boolean): Promise<void> {
  await api({ action: 'chats', tabId, on });
  await refreshSharing();
}

export async function stopShare(tabId: string): Promise<void> {
  await api({ action: 'stop', tabId });
  showToast('Sharing stopped. Everyone keeps their own copy.');
  await refreshSharing();
}

export async function leaveShare(tabId: string): Promise<void> {
  await api({ action: 'leave', tabId });
  showToast('You left. Your copy of the goal is kept.');
  closeDialog();
  await refreshSharing();
}

export function profileDraft(profile?: MemberProfile) {
  return {
    kind: profile?.kind ?? 'person',
    name: profile?.name ?? sharing.status?.defaultName ?? '',
    providerHandle: profile?.kind === 'agent' ? profile.providerHandle : '',
  };
}

export type ProfileDraft = ReturnType<typeof profileDraft>;

export async function saveProfile(tabId: string, draft: ProfileDraft): Promise<void> {
  const profile = memberProfile(draft);
  await api({ action: 'profile', tabId, profile });
  const share = shareFor(tabId);
  if (share) share.profile = profile;
  showToast('Profile saved for this goal.');
}

export async function joinShare(code: string, draft: ProfileDraft): Promise<void> {
  if (!code.trim()) throw new Error('Enter an invite link or share code.');
  const result = await api<ShareInfo>({ action: 'join', code: inviteCode(code), profile: memberProfile(draft) });
  showToast(result.profile ? `Joined “${result.title}”. It appears in your goals in a moment.` : 'Joined. Update Goaal on this computer to save your profile.');
  closeDialog();
  await refreshSharing();
}

export async function listShareMembers(tabId: string): Promise<ShareMembers> {
  return api<ShareMembers>({ action: 'members', tabId });
}

export async function removeShareMember(tabId: string, member: Pick<ShareMember, 'memberId' | 'name'>): Promise<void> {
  await api({ action: 'remove', tabId, memberId: member.memberId });
  showToast(`${memberLabel(member)} was removed. Their copy no longer syncs.`);
  await refreshSharing();
}

// An invite link opens the join dialog, filled in.
function openInvite(): void {
  // StartPage.vue shows an invite that can't be opened online.
  if (inCloud) { showInvite(); if (!isOnlineInvite.value) return; }
  if (!isOwner.value) return;
  const code = takeInvite();
  if (!code) return;
  sharing.invite = code;
  openJoin();
}

// Returns false when the clipboard refused: select the input so the user can copy it.
export async function copyInvite(text: string, message: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(message);
    return true;
  } catch {
    showToast('Press Ctrl+C or Cmd+C to copy it');
    return false;
  }
}

let started = false;

export function startSharing(): void {
  if (started) return;
  started = true;
  openInvite();
  addEventListener('hashchange', openInvite);
  let known = newsOf.sharing();
  void refreshSharing();
  onNews(() => {
    if (!news.open || newsOf.sharing() === known) return;
    known = newsOf.sharing();
    void refreshSharing();
  });
  // While the server hears about every shared goal by itself, there is nothing to ask for. Except in the Members window:
  // someone can get another name, or connect an app, and nothing says so.
  const isLive = (): boolean => inCloud && news.open && state.ui.dialog !== 'share' && !sharing.stale && sharing.status?.shares?.every(share => share.live && !share.error) === true;
  // Nobody says when someone who just vanished stops being online.
  const isDue = (): boolean => Boolean(sharing.status?.shares?.length) && Date.now() - askedAt >= news.checkMs;
  setInterval(() => { if ((!isLive() || isDue()) && (!inCloud || !document.hidden)) void refreshSharing(); }, POLL_MS);
}
