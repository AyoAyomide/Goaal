// Goals on Goaal's own server, for people who have nothing installed. Only the hosted site has it, and only when
// the page names a server (see `cloudUrl` in src/local-api.ts).
//
// Someone can also sign in, and keep the goals that they made as a guest: see sign-in.ts and open-account.ts.
// Nobody needs an account: startOnline() makes a guest, and its token stays in this browser. The server deletes the
// goals of a guest that nobody used for some days. Starting and ending reload the page, so the goals of two guests are
// never in memory together.
import { reactive } from 'vue';
import {
  apiFetch, cloudUrl, forgetGuest, GUEST_KEY, isGuest, saveGuest, whenGuestEnded,
} from '../local-api.ts';
import { formatDate } from '../i18n/index.ts';

const HOUR = 60 * 60 * 1000;
const ASK_AGAIN_MS = 15_000;
const hasGuest = (): boolean => { try { return Boolean(localStorage.getItem(GUEST_KEY)); } catch { return false; } };
const NO_STORAGE = 'This browser doesn’t let Goaal save anything, so you can’t start here. Allow site data, or use another browser.';

export const guest = reactive({
  // Whether the server lets people start without an account, and for how many days it keeps goals that nobody uses.
  allowed: false,
  days: 0,
  // The relay that its shared goals go through.
  relay: '',
  // Where apps and agents connect to it, when it lets apps ask for access.
  mcp: '',
  // Whether the server has workspaces. An older one does not. Null: it did not answer yet.
  workspaces: null as boolean | null,
  // When the goals are deleted, as the server said last.
  expiresAt: '',
  // The server does not know this guest anymore.
  ended: false,
  starting: false,
  deleting: false,
  error: '',
});

export async function askCloud(): Promise<void> {
  if (!cloudUrl) return;
  try {
    const response = await fetch(`${cloudUrl}/api/info`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(4000) });
    const info = await response.json() as { app?: string; guests?: boolean; guestDays?: number; relay?: string | null; mcp?: string | null; workspaces?: boolean };
    guest.allowed = response.ok && info.app === 'goaal' && info.guests === true;
    guest.days = info.guestDays ?? 0;
    guest.relay = info.relay ?? '';
    guest.mcp = info.mcp ?? '';
    if (response.ok && info.app === 'goaal') guest.workspaces = info.workspaces === true;
  } catch { /* It can't be reached: the page only says how to install Goaal. */ }
}

// Without an answer the page does not know what this server can do, such as workspaces. So it asks until there is one.
export function askCloudUntilAnswered(): void {
  const ask = (): void => { if (guest.workspaces === null && !document.hidden) void askCloud(); };
  const timer = setInterval(() => { if (guest.workspaces === null) ask(); else clearInterval(timer); }, ASK_AGAIN_MS);
  addEventListener('online', ask);
}

// Makes a guest and opens the app. If another tab did so meanwhile, it opens those goals.
export async function startOnline({ again = false } = {}): Promise<void> {
  if (guest.starting) return;
  guest.starting = true;
  guest.error = '';
  try {
    if (again || !hasGuest()) {
      const response = await fetch(`${cloudUrl}/api/guest`, { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(15000) });
      const data = await response.json().catch(() => ({})) as { token?: string; error?: string };
      if (!response.ok || !data.token) { guest.error = data.error || 'Goaal could not start. Try again.'; return; }
      // Only now: without a new guest, the old copy stays.
      if (again) forgetGuest();
      try { saveGuest(data.token); } catch { guest.error = NO_STORAGE; return; }
    }
    location.reload();
  } catch {
    guest.error = 'Could not reach Goaal. Check your connection, then try again.';
  } finally { guest.starting = false; }
}

// After the goals of a guest were deleted: a new guest, without the old copy in this browser.
export const startAgain = (): Promise<void> => startOnline({ again: true });

// Deletes everything on the server now, and then the copy in this browser.
export async function deleteOnline(): Promise<void> {
  if (guest.deleting) return;
  guest.deleting = true;
  guest.error = '';
  try {
    const response = await apiFetch('/api/account', { method: 'DELETE', signal: AbortSignal.timeout(30000) });
    // 401: they are gone already, such as from another tab.
    if (!response.ok && response.status !== 401) {
      guest.error = (await response.json().catch(() => ({})) as { error?: string }).error || 'Goaal could not delete your goals. Try again.';
      guest.deleting = false;
      return;
    }
    forgetGuest();
    location.reload();
  } catch {
    guest.error = 'Could not reach Goaal, so your goals may still be there. Check your connection, then try again.';
    guest.deleting = false;
  }
}

async function readDate(): Promise<void> {
  if (document.hidden) return;
  try {
    const response = await apiFetch('/api/account', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (response.ok) guest.expiresAt = (await response.json() as { expiresAt: string | null }).expiresAt ?? '';
  } catch { /* The date from before still shows. */ }
}

export function deleteDate(style: 'short' | 'long'): string {
  return guest.expiresAt ? formatDate(guest.expiresAt, { day: 'numeric', month: style, ...(style === 'long' ? { year: 'numeric' } : {}) }) : '';
}

// After the first sync, which counts as use and can move the date.
export function followGuest(): void {
  if (!isGuest) return;
  void readDate();
  setInterval(readDate, HOUR);
  // Another tab started again: this page has the wrong goals then.
  addEventListener('storage', event => { if (event.key === GUEST_KEY) location.reload(); });
}

whenGuestEnded(() => {
  if (guest.ended || guest.deleting) return;
  guest.ended = true;
  void askCloud();
});
