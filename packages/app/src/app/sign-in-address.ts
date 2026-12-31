// The addresses of the sign-in: /auth/google, /auth/callback, /auth/action and /auth/cli. They carry codes and tokens, so
// src/main.ts imports this file first: it takes them out of the address before anything else happens.
//
// Also what this tab remembers while someone is away at Google or an OpenID service, and where they go on after a sign-in.
// That is never an address, only what they were doing, so no link can send them to another site.
import { signInUrl } from '../site.ts';

const BASE = import.meta.env.BASE_URL;
export const homeUrl = (): string => new URL(BASE, location.origin).href;
export const pageUrl = (page: 'google' | 'callback'): string => `${homeUrl()}auth/${page}`;

// Why someone signs in. again: their session ended. prove: before they approve a computer. delete: before they delete
// their account.
export type Why = 'sign-in' | 'again' | 'prove' | 'delete';
// `secret`: the nonce for Google, or the browserSecret of the service.
export interface Trip { state: string; secret: string; why: Why }
// cli: the code of a command that waits.
// hash: an invite or the request of an app, as it was in the address.
export interface Next { cli?: string; hash?: string }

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
export const rememberHash = (): void => { if (isOurs(location.hash)) setNext({ hash: location.hash }); };

export interface Arrival { page: string; sent: URLSearchParams }

export const arrival: Arrival | null = (() => {
  if (!signInUrl || !location.pathname.startsWith(`${BASE}auth/`)) return null;
  const page = location.pathname.slice(`${BASE}auth/`.length).replace(/\/$/, '');
  // Google answers after the #, the others after the ?.
  const sent = new URLSearchParams(page === 'google' ? location.hash.slice(1) : location.search);
  const { hash } = next();
  // What they were looking at when they left is in the address again.
  const isBack = page === 'google' || page === 'callback';
  history.replaceState(null, '', BASE + (isBack && hash && isOurs(hash) ? hash : ''));
  if (isBack) setNext({ hash: undefined });
  return { page, sent };
})();
