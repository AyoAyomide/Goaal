// Where the web app finds the goals: always on the server that belongs to the page.
//   On this computer: the page was opened from goaal itself (http://127.0.0.1:4317), so API calls use relative URLs.
//   Online: the page came from the hosted site (goaal.app), and asks the server for goals online, as a guest who
//     has nothing installed (src/app/guest.ts), or as someone who signed in (src/app/session.ts).
// The hosted site never talks to the goaal app on someone's computer.
import { copiesOf, personFetch, readSession } from './app/session.ts';
import { cloudUrl } from './site.ts';

export { cloudUrl, hosted, popularPlaybooksUrl, signInUrl, siteRelay, website } from './site.ts';
export const DEFAULT_LOCAL_PORT = 4317;
export const GUEST_KEY = 'goaal.guest.token';

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

// The open workspace is in the address: https://goaal.app/?w=<its ID>. So a link or a reload opens the same one, and two
// tabs can have two of them. Without it, the page shows Drafts.
export const PLACE_PARAM = 'w';
export const isPlaceId = (id: string): boolean => /^[A-Za-z0-9_-]{1,100}$/.test(id);
export const askedPlace: string = new URLSearchParams(location.search).get(PLACE_PARAM) ?? '';

// Whose goals this page shows, and of which place. Decided once: starting, signing in, signing out and opening another
// workspace reload the page. Only `drafts` can change, once the server says which place that is.
export const person: { id: string; email: string; workspace: string; drafts: string } | null = (() => {
  const session = cloudUrl ? readSession() : null;
  if (!session?.workspace) return null;
  return { id: session.user.id, email: session.user.email, workspace: isPlaceId(askedPlace) ? askedPlace : session.workspace, drafts: session.workspace };
})();
export const inDrafts = (): boolean => !person || person.workspace === person.drafts;
export const placeUrl = (id: string): string => import.meta.env.BASE_URL + (id && id !== person?.drafts ? `?${PLACE_PARAM}=${encodeURIComponent(id)}` : '');
const openGuest = person ? '' : stored(GUEST_KEY) ?? '';
export const isGuest: boolean = Boolean(cloudUrl) && Boolean(openGuest);
export const inCloud: boolean = isGuest || person !== null;

// What this browser keeps of the goals. Until Goaal 2.0 the hosted site also kept a copy of those on someone's
// computer. They must never get to the server, so goals online have their own names.
// Each guest too, and each workspace of each person: a page that is still open can't mix its goals with those of
// another one.
export const guestCopies = (token: string): string => `goaal.cloud.${token.slice(-8)}.`;
export const workspaceCopies = (id: string, workspace: string): string => `${copiesOf(id)}${workspace}.`;
const copies = person ? workspaceCopies(person.id, person.workspace) : isGuest ? guestCopies(openGuest) : '';
export const storageKey = (name: string): string => copies + name;
// The same for small things about goals that have one name for everyone else. They go when the person signs out.
export const personKey = (name: string): string => person ? storageKey(name) : name;
// How long to wait between two questions for news. The server has many people to answer.
export const pollEvery = (ms: number): number => inCloud ? ms * 5 : ms;

// Whether this page may still keep its copy of the goals. Not after its guest was deleted or started again, or its
// person signed out: a page that closes while it saves would write the old copy back.
export const mayKeepCopy = (): boolean => person ? readSession()?.user.id === person.id : !isGuest || stored(GUEST_KEY) === openGuest;
export const guestToken = (): string => cloudUrl ? stored(GUEST_KEY) ?? '' : '';
export function saveGuest(token: string): void { localStorage.setItem(GUEST_KEY, token); }
// Everything of guests goes. The goals of someone who signed in stay.
export function forgetGuest(): void {
  try {
    localStorage.removeItem(GUEST_KEY);
    const session = readSession();
    for (const key of Object.keys(localStorage)) if (key.startsWith('goaal.cloud.') && !(session && key.startsWith(copiesOf(session.user.id)))) localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
  if (typeof caches !== 'undefined') void caches.delete('goaal-images').catch(() => {});
}

export const apiUrl = (path: string): string => inCloud ? cloudUrl + path : path;

export const ACCESS_HEADER = 'Goaal-Access';
export const PLACE_HEADER = 'Goaal-Workspace';

// The socket that says when something changed: src/news.ts. A browser can't send headers with it, so online the page first
// asks for a ticket, with its sign-in and workspace as always. The ticket opens one socket, and only it is in the list of
// protocols, which a log may keep. Null: no ticket, such as when they are not signed in anymore.
export async function newsSocket(): Promise<WebSocket | null> {
  let ticket = '';
  if (inCloud) {
    const response = await apiFetch('/api/news/ticket', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    ({ ticket } = await response.json() as { ticket: string });
  }
  return new WebSocket(new URL(apiUrl('/api/news'), location.href).href.replace(/^http/, 'ws'), ['goaal-v1', ...(ticket ? [`goaal-ticket.${ticket}`] : [])]);
}

let onAnswer: ((access: string | null, code: string, ok: boolean) => void) | null = null;
// src/app/access.ts asks to hear what each answer about the goals of this page says about the access of this person.
export function whenAnswered(handler: NonNullable<typeof onAnswer>): void { onAnswer = handler; }
// These are about the account, or about more than one place.
const NOT_GOALS = /^\/api\/(workspaces|invites|account|apps|agents|guest|info|goals|news)\b/;

// The code of a refusal, without using up the answer.
export async function refusalCode(response: Response): Promise<string> {
  if (response.status !== 403 && response.status !== 404) return '';
  return (await response.clone().json().catch(() => null) as { code?: string } | null)?.code ?? '';
}

let onGuestEnded: (() => void) | null = null;
// src/app/guest.ts asks to hear when the server does not know this guest anymore.
export function whenGuestEnded(handler: () => void): void { onGuestEnded = handler; }

// fetch() for the API: the right address, and online the token of the guest or the person, and their workspace.
// A request about another place has the header already.
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!inCloud) return fetch(path, init);
  const headers = new Headers(init.headers);
  if (person) {
    const isHere = !headers.has(PLACE_HEADER) && !NOT_GOALS.test(path);
    if (!headers.has(PLACE_HEADER)) headers.set(PLACE_HEADER, person.workspace);
    const response = await personFetch(person.id, apiUrl(path), { ...init, headers });
    // Before anyone reads the answer, so that nothing uses it after the access ended.
    if (isHere) onAnswer?.(response.headers.get(ACCESS_HEADER), await refusalCode(response), response.ok);
    return response;
  }
  headers.set('Authorization', `Bearer ${openGuest}`);
  const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit' });
  // After a sign-in, in this tab or another, the goals are in the account: the guest did not end.
  if (response.status === 401 && path !== '/api/info' && stored(GUEST_KEY) === openGuest && !readSession()) onGuestEnded?.();
  return response;
}
