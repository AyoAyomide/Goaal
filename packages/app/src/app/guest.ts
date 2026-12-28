// Goals on Goaal's own server, for people who have nothing installed. Only the hosted site has it, and only when
// the page names a server (see `cloudUrl` in src/local-api.ts).
//
// Nobody needs an account: startOnline() makes a guest, and its token stays in this browser. The server deletes the
// goals of a guest that nobody used for some days. Every choice between this server and the goaal app on this
// computer reloads the page, so the goals of one are never in memory together with those of the other.
import { reactive } from 'vue';
import {
  apiFetch, cloudUrl, forgetGuest, GUEST_KEY, guestToken, HOME_KEY, inCloud, saveGuest, setHome, whenGuestEnded,
} from '../local-api.ts';

const HOUR = 60 * 60 * 1000;
const NO_STORAGE = 'This browser doesn’t let Goaal save anything, so you can’t start here. Allow site data, or use another browser.';

export const guest = reactive({
  // Whether the server lets people start without an account, and for how many days it keeps goals that nobody uses.
  allowed: false,
  days: 0,
  // When the goals are deleted, as the server said last.
  expiresAt: '',
  // The server does not know this guest anymore.
  ended: false,
  starting: false,
  deleting: false,
  error: '',
});

export const hasGuest = (): boolean => Boolean(guestToken());

export async function askCloud(): Promise<void> {
  if (!cloudUrl) return;
  try {
    const response = await fetch(`${cloudUrl}/api/info`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(4000) });
    const info = await response.json() as { app?: string; guests?: boolean; guestDays?: number };
    guest.allowed = response.ok && info.app === 'goaal' && info.guests === true;
    guest.days = info.guestDays ?? 0;
  } catch { /* It can't be reached: the page offers only the goaal app on this computer. */ }
}

// Opens the goals of this browser's guest, or makes a new guest first.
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
    try { setHome('cloud'); } catch { guest.error = NO_STORAGE; return; }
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

// The guest stays, so the goals are there on the way back.
export function useThisComputer(): void {
  setHome('computer');
  location.reload();
}

async function readDate(): Promise<void> {
  if (document.hidden) return;
  try {
    const response = await apiFetch('/api/account', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (response.ok) guest.expiresAt = (await response.json() as { expiresAt: string | null }).expiresAt ?? '';
  } catch { /* The date from before still shows. */ }
}

export function deleteDate(style: 'short' | 'long'): string {
  return guest.expiresAt ? new Date(guest.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: style, ...(style === 'long' ? { year: 'numeric' } : {}) }) : '';
}

// After the first sync, which counts as use and can move the date.
export function followGuest(): void {
  if (!inCloud) return;
  void readDate();
  setInterval(readDate, HOUR);
  // Another tab started again, or went to this computer: this page has the wrong goals then.
  addEventListener('storage', event => { if (event.key === GUEST_KEY || event.key === HOME_KEY) location.reload(); });
}

whenGuestEnded(() => {
  if (guest.ended || guest.deleting) return;
  guest.ended = true;
  void askCloud();
});
