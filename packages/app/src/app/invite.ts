// Invite links: https://goaal.app/#join=<share code>. The code goes after the #, which a browser
// never sends to the site: it holds the key to the goal.
//
// On the hosted site, an invite can arrive before Goaal runs on this computer. Starting Goaal then
// opens a new tab, so the invite waits in this browser's storage, and the first tab that is ready
// and on screen takes it (takeInvite). LocalConnect.vue shows `waitingInvite` until then.
import { ref } from 'vue';

const INVITE = '#join=';
const WAITING_KEY = 'goaal.invite';
const KEPT_MS = 24 * 60 * 60 * 1000;

export const inviteLink = (code: string): string => `https://goaal.app/${INVITE}${code}`;
// The code in an invite link; other text (a code, or an old share link) stays as it is.
export const inviteCode = (text: string): string => text.includes(INVITE) ? text.slice(text.indexOf(INVITE) + INVITE.length).trim() : text.trim();

export const waitingInvite = ref('');
let stored = false;

const fromAddress = (): string => location.hash.startsWith(INVITE) ? inviteCode(location.hash) : '';

// Keeps the invite in the address until Goaal is connected. The address stays, so it can be copied.
export function holdInvite(): void {
  const code = fromAddress();
  if (!code) return;
  waitingInvite.value = code;
  try {
    localStorage.setItem(WAITING_KEY, JSON.stringify({ code, at: Date.now() }));
    stored = true;
  } catch { /* storage unavailable: only this tab has it */ }
}

function takeStored(): string {
  try {
    const kept = JSON.parse(localStorage.getItem(WAITING_KEY) ?? 'null') as { code?: unknown; at?: unknown } | null;
    localStorage.removeItem(WAITING_KEY);
    return typeof kept?.code === 'string' && typeof kept.at === 'number' && Date.now() - kept.at < KEPT_MS ? kept.code : '';
  } catch { return ''; }
}

// The invite to open now, or ''. It is taken out of the address, the history and the storage.
export function takeInvite(): string {
  const kept = takeStored();
  const here = fromAddress() || waitingInvite.value;
  if (fromAddress()) history.replaceState(null, '', location.pathname + location.search);
  // This tab stored its invite and it is gone: another tab has opened it.
  const taken = stored && !kept && here === waitingInvite.value;
  waitingInvite.value = '';
  stored = false;
  return taken ? '' : here || kept;
}
