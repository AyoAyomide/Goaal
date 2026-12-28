// Where the web app finds the goals: in the goaal app on this computer, or on Goaal's own server.
//   Local mode: the page was opened from goaal itself (http://127.0.0.1:4317), so API calls
//     use relative URLs on the same origin, as before.
//   Hosted mode: the page came from the hosted site. It holds no data and calls
//     http://127.0.0.1:<port> directly, sending the pairing token from `goaal pair`.
//   Online: also on the hosted site, for a guest, who has nothing installed (src/app/guest.ts).

// The oldest local API this web app works with (API_VERSION in packages/server/src/constants/index.ts).
// 2 (Goaal 1.3): share codes and member lists in /api/shares.
// 3 (Goaal 1.5): gl_ task IDs. An older Goaal numbers every task again when this app saves, so an ID
// an agent knows would name another task.
export const MIN_API_VERSION = 3;
export const DEFAULT_LOCAL_PORT = 4317;
const TOKEN_KEY = 'goaal.pairing.token';
const PORT_KEY = 'goaal.pairing.port';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const hosted: boolean = typeof location !== 'undefined' && !LOOPBACK.has(location.hostname);

// The server for goals online, from <meta name="goaal-cloud">. GOAAL_CLOUD_URL fills it in when the site is built.
// Empty: this site offers only the goaal app on this computer.
export const cloudUrl: string = hosted && typeof document !== 'undefined'
  ? (document.querySelector<HTMLMetaElement>('meta[name="goaal-cloud"]')?.content ?? '').replace(/\/$/, '') : '';
export const HOME_KEY = 'goaal.home';
export const GUEST_KEY = 'goaal.guest.token';

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

// Whether this page shows the goals online. Decided once: another choice reloads the page. A pairing link from the
// goaal app on this computer always opens the goals there.
const openGuest = stored(GUEST_KEY) ?? '';
export const inCloud: boolean = Boolean(cloudUrl) && stored(HOME_KEY) === 'cloud' && Boolean(openGuest) && !location.hash.startsWith('#pair=');
// What this browser keeps of the goals. Those of this computer must never get to the server, so each has its own.
// Each guest too: a page of an old guest that is still open can't mix its goals with those of a new one.
export const storageKey = (name: string): string => inCloud ? `goaal.cloud.${openGuest.slice(-8)}.${name}` : name;
// How long to wait between two questions for news. The server has many people to answer.
export const pollEvery = (ms: number): number => inCloud ? ms * 5 : ms;

export const guestToken = (): string | null => stored(GUEST_KEY);
// Whether the person has just chosen this computer. True once: after that, a page asks again before it looks for Goaal.
export function takeComputerChoice(): boolean {
  if (stored(HOME_KEY) !== 'computer') return false;
  localStorage.removeItem(HOME_KEY);
  return true;
}
export function setHome(home: 'cloud' | 'computer'): void { localStorage.setItem(HOME_KEY, home); }
// Whether this page may still keep its copy of the goals. Not after its guest was deleted or started again: a page
// that closes while it saves would write the old copy back.
export const mayKeepCopy = (): boolean => !inCloud || stored(GUEST_KEY) === openGuest;
export function saveGuest(token: string): void { localStorage.setItem(GUEST_KEY, token); }
export function forgetGuest(): void {
  try {
    localStorage.removeItem(GUEST_KEY);
    for (const key of Object.keys(localStorage)) if (key.startsWith('goaal.cloud.')) localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}

export function localPort(): number {
  const port = Number(stored(PORT_KEY));
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_LOCAL_PORT;
}

export const localOrigin = (): string => `http://127.0.0.1:${localPort()}`;
export const apiUrl = (path: string): string => inCloud ? cloudUrl + path : hosted ? localOrigin() + path : path;
export const pairingToken = (): string | null => stored(TOKEN_KEY);

export function savePort(port: number): void {
  localStorage.setItem(PORT_KEY, String(port));
}

export function savePairing(token: string, port?: number): void {
  localStorage.setItem(TOKEN_KEY, token);
  if (port) savePort(port);
}

export function forgetPairing(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ }
}

let onUnpaired: (() => void) | null = null;
// src/app/local-connect.ts asks to hear when the local app stops accepting this browser.
export function whenUnpaired(handler: () => void): void { onUnpaired = handler; }
let onGuestEnded: (() => void) | null = null;
// src/app/guest.ts asks to hear when the server does not know this guest anymore.
export function whenGuestEnded(handler: () => void): void { onGuestEnded = handler; }

// fetch() for the API: the right address, plus the pairing token in hosted mode, or the guest's token online.
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!hosted) return fetch(path, init);
  const headers = new Headers(init.headers);
  const token = inCloud ? openGuest : pairingToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit' });
  if (response.status === 401 && path !== '/api/info') (inCloud ? onGuestEnded : onUnpaired)?.();
  return response;
}
