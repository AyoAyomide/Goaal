// Where the web app finds the goals: always on the server that belongs to the page.
//   On this computer: the page was opened from goaal itself (http://127.0.0.1:4317), so API calls use relative URLs.
//   Online: the page came from the hosted site (goaal.app), and asks the server for goals online, as a guest who
//     has nothing installed (src/app/guest.ts).
// The hosted site never talks to the goaal app on someone's computer.

export const DEFAULT_LOCAL_PORT = 4317;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const hosted: boolean = typeof location !== 'undefined' && !LOOPBACK.has(location.hostname);

// The addresses in the page's <meta> tags come from packages/app/.env when the web app is built.
const setting = (name: string): string =>
  typeof document === 'undefined' ? '' : (document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '').replace(/\/$/, '');

// The server for goals online: GOAAL_CLOUD_URL.
// Empty: this site only says how to install Goaal.
export const cloudUrl: string = hosted ? setting('goaal-cloud') : '';
// The relay that the share window uses: GOAAL_RELAY_URL. Empty: the one this computer used last, or the window asks.
export const siteRelay: string = setting('goaal-relay');
// The website with this site's landing page, privacy and terms: GOAAL_WEBSITE_URL. Empty: the app shows no links to them.
export const website: string = setting('goaal-website');
// Popular playbooks catalog URL: GOAAL_POPULAR_PLAYBOOKS_URL. Empty on local/self-hosted builds: Popular tab is hidden.
export const popularPlaybooksUrl = (): string => setting('goaal-popular-playbooks');
export const GUEST_KEY = 'goaal.guest.token';

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

// Whether this page shows the goals of a guest. Decided once: starting and ending reload the page.
const openGuest = stored(GUEST_KEY) ?? '';
export const inCloud: boolean = Boolean(cloudUrl) && Boolean(openGuest);
// What this browser keeps of the goals. Until Goaal 2.0 the hosted site also kept a copy of those on someone's
// computer. They must never get to the server, so goals online have their own names.
// Each guest too: a page of an old guest that is still open can't mix its goals with those of a new one.
export const storageKey = (name: string): string => inCloud ? `goaal.cloud.${openGuest.slice(-8)}.${name}` : name;
// How long to wait between two questions for news. The server has many people to answer.
export const pollEvery = (ms: number): number => inCloud ? ms * 5 : ms;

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

export const apiUrl = (path: string): string => inCloud ? cloudUrl + path : path;

// The socket that says when something changed: src/news.ts. A browser can't send headers with it, and a token in the
// address would end up in logs, so the token is in the list of protocols.
export const newsSocket = (): WebSocket => new WebSocket(new URL(apiUrl('/api/news'), location.href).href.replace(/^http/, 'ws'), ['goaal-v1', ...(inCloud ? [`goaal-auth.${openGuest}`] : [])]);

let onGuestEnded: (() => void) | null = null;
// src/app/guest.ts asks to hear when the server does not know this guest anymore.
export function whenGuestEnded(handler: () => void): void { onGuestEnded = handler; }

// fetch() for the API: the right address, and online the guest's token.
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!inCloud) return fetch(path, init);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${openGuest}`);
  const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit' });
  if (response.status === 401 && path !== '/api/info') onGuestEnded?.();
  return response;
}
