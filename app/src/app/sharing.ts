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
//   createShare(tabId, relay)      'Create invite link'.
//   stopShare(tabId)               'Stop sharing' (the UI asks twice: first click shows
//                                  'Click again to stop for everyone').
//   leaveShare(tabId)              'Leave' (closes the dialog).
//   joinShare(link)                'Join' (closes the dialog).
//   copyInviteLink(link) -> bool   copies; false means the UI should select the link input.
// Helpers: ago(iso), relayHost(url), SHARE_TEXT (static copy used by the dialog).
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
  relay?: string;
  link: string;
  lastSyncAt?: string | null;
  error?: string | null;
  members?: { joined: number; online: number };
}

interface ShareNotice {
  title?: string;
  reason: string;
}

export interface ShareStatus {
  relay?: string | null;
  shares?: ShareInfo[];
  notices?: ShareNotice[];
}

export interface SharingState {
  status: ShareStatus | null;
  available: boolean;
}

export const sharing: SharingState = reactive<SharingState>({ status: null, available: true });

// Static texts of the share / join dialogs, unchanged from the legacy UI.
export const SHARE_TEXT = {
  unavailable: 'Sharing needs the Goaal app. Run goaal in a terminal, then open this page from it.',
  titleNone: 'Share this goal',
  titleShared: (title: string) => `Sharing “${title}”`,
  intro: 'People you send the link to get their own copy of this goal, and changes sync both ways. It is encrypted before it leaves this computer; the relay cannot read it. Your other goals stay private.',
  relayLabel: 'Relay address',
  relayPlaceholder: 'https://relay.example.com',
  relayChange: (host: string) => `Relay: ${host} · change`,
  create: 'Create invite link',
  joinedLabel: 'people joined',
  onlineLabel: 'working now',
  inviteLabel: 'Invite link',
  inviteWarning: 'Anyone with this link can read and edit this goal. Send it only to people you trust.',
  copy: 'Copy link',
  stop: 'Stop sharing',
  stopArmed: 'Click again to stop for everyone',
  memberIntro: 'This goal was shared with you. Your changes sync to everyone working on it.',
  leave: 'Leave',
  lastSynced: (iso: string | null | undefined) => `Last synced ${ago(iso)}.`,
  syncProblem: (error: string) => `Sync problem: ${error}`,
  joinTitle: 'Join a shared goal',
  joinIntro: 'Paste the invite link you were sent. The goal is added to your goals and stays in sync.',
  joinPlaceholder: 'https://…/s/…#k=…',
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

export async function createShare(tabId: string, relay: string): Promise<void> {
  await api({ action: 'create', tabId, relay });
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

export async function joinShare(link: string): Promise<void> {
  const result = await api<{ title?: string }>({ action: 'join', link });
  showToast(`Joined “${result.title}”. It appears in your goals in a moment.`);
  closeDialog();
  await refreshSharing();
}

// Returns false when the clipboard refused: select the link input so the user can copy it.
export async function copyInviteLink(link: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(link);
    showToast('Invite link copied');
    return true;
  } catch {
    showToast('Press Ctrl+C or Cmd+C to copy the link');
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
