// Sharing a goal through a relay, moved from the legacy src/share-ui.ts (visuals removed).
// Talks to the local Goaal app at /api/shares; when that is unavailable (for example under
// `vite dev`) `sharing.available` is false and the share dialog shows UNAVAILABLE_TEXT.
//
// State (`sharing`, reactive):  status (last /api/shares answer), available.
// Getters: activeShare (share of the active goal, if any), shareIndicator (header pill:
//   { text, title } or null when hidden).
// Actions (all throw Error with a user-facing message; show it in the dialog's role="alert" line):
//   openShare() / openJoin()       open the 'share' / 'join' dialog (openShare also refreshes).
//   refreshSharing()               poll now (also every 5 s; notices become toasts, then dismissed).
//   createShare(tabId, relay)      'Create share code'.
//   stopShare(tabId)               'Stop sharing' (the UI asks twice: first click shows
//                                  'Click again to stop for everyone').
//   leaveShare(tabId)              'Leave' (closes the dialog).
//   joinShare(code, draft)         'Join' (closes the dialog). Old share links work too.
//   saveProfile(tabId, draft)      update your profile for one joined goal.
//   listShareMembers(tabId)        host only: who joined (members is null when the relay only counts).
//   removeShareMember(tabId, member) host only: removes one person; their copy stops syncing.
//   copyShareCode(code) -> bool    copies; false means the UI should select the code input.
// Helpers: ago(iso), relayHost(url), memberLabel(member), shortMemberId(id),
//   SHARE_TEXT (static copy used by the dialog).
import { memberProfile } from '../../../core/src/shared/member-profile.ts';
import type { MemberProfile } from '../../../core/src/shared/member-profile.ts';
import { apiFetch } from '../local-api.ts';
import { computed, reactive } from 'vue';
import { activeTab, closeDialog, openDialog, showToast } from './store.ts';
import '../styles/share.css';

const POLL_MS = 5000;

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
}

export const sharing: SharingState = reactive<SharingState>({ status: null, available: true });

// Static texts of the share / join dialogs.
export const SHARE_TEXT = {
  unavailable: 'Sharing needs the Goaal app. Run goaal in a terminal, then open this page from it.',
  titleNone: 'Share this goal',
  titleShared: (title: string) => `Sharing “${title}”`,
  intro: 'People you send the code to get their own copy of this goal, and changes sync both ways. It is encrypted before it leaves this computer; the relay cannot read it. Your other goals stay private. Names on tasks are shared too.',
  relayLabel: 'Relay address',
  relayPlaceholder: 'https://relay.example.com',
  relayChange: (host: string) => `Relay: ${host} · change`,
  create: 'Create share code',
  joinedLabel: 'members joined',
  onlineLabel: 'working now',
  codeLabel: 'Share code',
  inviteWarning: 'Anyone with this code can read and edit this goal. Send it only to people you trust.',
  chats: 'Share chats',
  chatsNew: 'Everyone who joins sees this goal’s task chats, with past messages.',
  chatsOn: 'Members see this goal’s task chats, with past messages. If you turn this off, they keep the messages they already have.',
  chatsOff: 'Chats stay on this computer. If you turn this on, members get all of this goal’s chats, with past messages.',
  chatsNoName: 'Members see a member ID on your posts. To show your name, run: goaal config set name "Your name"',
  chatsMemberOn: 'Task chats are shared. Everyone in this goal sees what you and your agents post, with your name.',
  chatsMemberOff: 'Task chats are not shared. What you post stays on this computer.',
  chatsTrimmed: 'The chats are too big to send in full. Only the newest messages are shared.',
  copy: 'Copy code',
  stop: 'Stop sharing',
  stopArmed: 'Click again to stop for everyone',
  memberIntro: 'This goal was shared with you. Your changes sync to everyone working on it.',
  leave: 'Leave',
  lastSynced: (iso: string | null | undefined) => `Last synced ${ago(iso)}.`,
  syncProblem: (error: string) => `Sync problem: ${error}`,
  peopleTitle: 'People who joined',
  peopleLoading: 'Loading members…',
  peopleEmpty: 'No one has joined yet.',
  peopleCountOnly: 'This relay shows how many people joined, but not who they are.',
  peopleRetry: 'Try again',
  memberName: (memberId: string) => `Member ${shortMemberId(memberId)}`,
  memberIdTitle: (memberId: string) => `Member ID: ${memberId}`,
  memberOnline: 'Online now',
  memberOffline: 'Offline',
  memberJoined: (joinedAt: number) => `joined ${ago(new Date(joinedAt).toISOString())}`,
  remove: 'Remove',
  removeLabel: (name: string) => `Remove ${name}`,
  removeConfirm: (name: string) => `Remove ${name}? Their copy stops syncing. They keep what they have. They can join again with the code, so to shut them out for good, stop sharing and share again.`,
  removeYes: 'Yes, remove',
  removeCancel: 'Cancel',
  joinTitle: 'Join a shared goal',
  joinIntro: 'Paste the share code you were sent. It starts with GOAAL-. The goal is added to your goals and stays in sync.',
  joinPlaceholder: 'GOAAL-…',
  join: 'Join',
  close: 'Close',
};

async function api<T>(body?: Record<string, unknown>): Promise<T> {
  const response = await apiFetch('/api/shares', body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }
    : { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  const data: T & { error?: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Sharing is unavailable (${response.status}).`);
  return data;
}

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return 'not yet';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return seconds < 60 ? 'just now' : seconds < 3600 ? `${Math.round(seconds / 60)} min ago` : new Date(iso).toLocaleString();
};

export const relayHost = (url: string): string => new URL(url).host;

export const shortMemberId = (memberId: string): string => memberId.slice(0, 8);

// The name to show for a member: the name they set (trimmed, at most 60 characters), or
// "Member abcdefgh" when they set none.
export function memberLabel(member: Pick<ShareMember, 'memberId' | 'name'>): string {
  const name = typeof member.name === 'string' ? [...member.name.replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim() : '';
  return name || SHARE_TEXT.memberName(member.memberId);
}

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
    title: share.error ? `Sync problem: ${share.error}` : `Last synced ${ago(share.lastSyncAt)}`,
  };
});

export async function refreshSharing(): Promise<void> {
  try {
    const status = await api<ShareStatus>();
    // Servers without sharing (such as Vite) answer with the app page instead.
    if (!Array.isArray(status?.shares)) throw new Error('Sharing is unavailable.');
    sharing.status = status;
    sharing.available = true;
    for (const notice of status.notices || []) showToast(`${notice.title ? `“${notice.title}”: ` : ''}${notice.reason}`);
    if (status.notices?.length) await api({ action: 'dismiss' });
  } catch {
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
  if (!code.trim()) throw new Error('Enter a share code.');
  const result = await api<ShareInfo>({ action: 'join', code, profile: memberProfile(draft) });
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

// Returns false when the clipboard refused: select the code input so the user can copy it.
export async function copyShareCode(code: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(code);
    showToast('Share code copied');
    return true;
  } catch {
    showToast('Press Ctrl+C or Cmd+C to copy the code');
    return false;
  }
}

let started = false;

export function startSharing(): void {
  if (started) return;
  started = true;
  void refreshSharing();
  setInterval(refreshSharing, POLL_MS);
}
