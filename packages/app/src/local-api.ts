// Where the web app finds the goals: always on the server that belongs to the page.
//   On this computer: the page was opened from goaal itself (http://127.0.0.1:4317), so API calls use relative URLs.
//   Online: the page came from the hosted site (goaal.app), and asks the server for goals online, as a guest who
//     has nothing installed (src/app/guest.ts), or as someone who signed in (src/app/session.ts).
// The hosted site never talks to the goaal app on someone's computer.
import { copiesOf, personFetch, readSession } from './app/session.ts';
import { cloudUrl } from './site.ts';

export { cloudUrl, hosted, signInUrl, siteRelay, website } from './site.ts';
export const DEFAULT_LOCAL_PORT = 4317;
export const GUEST_KEY = 'goaal.guest.token';

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

// Whose goals this page shows. Decided once: starting, signing in, signing out and opening another workspace reload
// the page.
export const person: { id: string; email: string; workspace: string } | null = (() => {
  const session = cloudUrl ? readSession() : null;
  return session?.workspace ? { id: session.user.id, email: session.user.email, workspace: session.workspace } : null;
})();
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
}

export const apiUrl = (path: string): string => inCloud ? cloudUrl + path : path;

let onGuestEnded: (() => void) | null = null;
// src/app/guest.ts asks to hear when the server does not know this guest anymore.
export function whenGuestEnded(handler: () => void): void { onGuestEnded = handler; }

// fetch() for the API: the right address, and online the token of the guest or the person, and their workspace.
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!inCloud) return fetch(path, init);
  const headers = new Headers(init.headers);
  if (person) {
    headers.set('Goaal-Workspace', person.workspace);
    return personFetch(person.id, apiUrl(path), { ...init, headers });
  }
  headers.set('Authorization', `Bearer ${openGuest}`);
  const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit' });
  // After a sign-in, in this tab or another, the goals are in the account: the guest did not end.
  if (response.status === 401 && path !== '/api/info' && stored(GUEST_KEY) === openGuest && !readSession()) onGuestEnded?.();
  return response;
}
