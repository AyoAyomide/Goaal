// The addresses of the sign-in: /auth/google, /auth/action and /auth/cli. They carry codes and tokens, so
// src/main.ts imports this file first: it takes them out of the address before anything else happens.
//
// Also what this tab remembers while someone is away at Google, and where they go on after a sign-in.
// That is never an address, only what they were doing, so no link can send them to another site.
import { signInUrl } from '../site.ts';

const BASE = import.meta.env.BASE_URL;
export const homeUrl = (): string => new URL(BASE, location.origin).href;
export const pageUrl = (page: 'google'): string => `${homeUrl()}auth/${page}`;

// Why someone signs in. again: their session ended. prove: before they approve a computer. delete: before they delete
// their account.
export type Why = 'sign-in' | 'again' | 'prove' | 'delete';
// `secret`: the nonce for Google. `verifier`: what proves to Google that the code it sends back is for this tab (PKCE).
export interface Trip { state: string; secret: string; verifier: string; why: Why }
// cli: the code of a command that waits.
// hash: an invite or the request of an app, as it was in the address.
// place: the workspace that was in the address.
// invite: the code of an invite to a workspace (workspace-invite.ts), until they joined or said no.
export interface Next { cli?: string; hash?: string; place?: string; invite?: string }

const TRIP_KEY = 'goaal.sign-in.trip';
const NEXT_KEY = 'goaal.sign-in.next';

function read<T>(key: string): T | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
function write(key: string, value: object | null): void {
  if (value && Object.keys(value).length) sessionStorage.setItem(key, JSON.stringify(value));
  else sessionStorage.removeItem(key);
}

export const saveTrip = (trip: Trip): void => write(TRIP_KEY, trip);
// Works once.
export function takeTrip(): Trip | null {
  const trip = read<Trip>(TRIP_KEY);
  write(TRIP_KEY, null);
  return trip;
}
export const next = (): Next => (signInUrl && read<Next>(NEXT_KEY)) || {};
export const setNext = (change: Next): void => write(NEXT_KEY, JSON.parse(JSON.stringify({ ...next(), ...change })) as Next);

// Only these two may be in the address after a sign-in: see connect-app.ts and invite.ts.
const isOurs = (hash: string): boolean => /^#(connect|join)=/.test(hash);
export const rememberHash = (): void => {
  const place = new URLSearchParams(location.search).get('w') ?? undefined;
  setNext({ place, ...(isOurs(location.hash) ? { hash: location.hash } : {}) });
};

const INVITE = '#invite=';
// The code of an invite in the address, or ''. It goes from the address and the history at once.
export function takeWorkspaceInvite(): string {
  if (!location.hash.startsWith(INVITE)) return '';
  const code = location.hash.slice(INVITE.length);
  history.replaceState(null, '', location.pathname + location.search);
  if (!/^[A-Za-z0-9._~-]{1,500}$/.test(code)) return '';
  setNext({ invite: code });
  return code;
}

export interface Arrival { page: string; sent: URLSearchParams }

export const arrival: Arrival | null = (() => {
  if (!signInUrl || !location.pathname.startsWith(`${BASE}auth/`)) return null;
  const page = location.pathname.slice(`${BASE}auth/`.length).replace(/\/$/, '');
  // Google answers after the ?, with a code that is of no use without what this tab and the sign-in service know.
  // /auth/action and /auth/cli prefer # (falling back to legacy ? links).
  const raw = (page === 'action' || page === 'cli') && location.hash.length > 1
      ? location.hash.slice(1)
      : location.search;
  const sent = new URLSearchParams(raw);
  const { hash, place } = next();
  // What they were looking at when they left is in the address again.
  const isBack = page === 'google';
  history.replaceState(null, '', BASE + (isBack && place ? `?w=${encodeURIComponent(place)}` : '') + (isBack && hash && isOurs(hash) ? hash : ''));
  if (isBack) setNext({ hash: undefined, place: undefined });
  return { page, sent };
})();
takeWorkspaceInvite();
