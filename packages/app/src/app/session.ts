// Someone who signed in, in this browser: their tokens, and requests with them. src/local-api.ts asks it who has the
// page, so nothing here may import that file.
//
// There is one session for all tabs, in localStorage. A refresh token works once, and using an old one ends the session.
// So only one tab at a time may change the session (navigator.locks), and it reads the session again when its turn comes.
//
// `workspace` is the ID of Drafts. It is empty until the goals of this person were opened here for the first time
// (open-account.ts). Until then the page still belongs to the guest, or to nobody. Which workspace a page shows is in its
// address: see local-api.ts.
import { signInUrl } from '../site.ts';

export const SESSION_KEY = 'goaal.session';

export interface Person { id: string; email: string; kinds: string[] }
export interface Session {
  access: string;
  refresh: string;
  // When the access token ends, on the clock of this device.
  until: number;
  user: Person;
  workspace: string;
  // The one that this person had here as a guest.
  guestWorkspace?: string;
  // They did not hear yet where the goals of the guest are: in Drafts (true), or in a workspace of their own (beside).
  tellGuest?: boolean | 'beside';
  // The account has no room for the goals of the guest. They wait in this browser, with the guest's token.
  guestLater?: boolean;
  // The session is over. The goals in this browser wait for the same person.
  ended?: boolean;
}

// What the service answers to a sign-in.
export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email?: string; providers?: { kind: string }[] };
  firebaseIdToken?: string;
}
export interface Answer<T> { ok: boolean; status: number; data: Partial<T> & { errors?: string } }

// Before the access token ends.
const EARLY = 60_000;
const WAIT = 15_000;

// Only when the browser refuses to store new tokens: the old ones do not work anymore.
let held: Session | null = null;

export function readSession(): Session | null {
  if (!signInUrl) return null;
  if (held) return held;
  try {
    const found = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    return found && typeof found.user?.id === 'string' && typeof found.access === 'string' ? found : null;
  } catch { return null; }
}

function writeSession(session: Session): void {
  const text = JSON.stringify(session);
  try { localStorage.setItem(SESSION_KEY, text); } catch (error) {
    // Full. Without the old one there is room for the new one.
    if (!readSession()) throw error;
    localStorage.removeItem(SESSION_KEY);
    try { localStorage.setItem(SESSION_KEY, text); } catch { held = session; return; }
  }
  held = null;
}

const queues = new Map<string, Promise<unknown>>();

// One tab at a time. A browser without locks (a site without HTTPS) only has this for one page.
export function alone<T>(name: string, work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(name, { signal: AbortSignal.timeout(WAIT * 2) }, work) as Promise<T>;
  const next = (queues.get(name) ?? Promise.resolve()).then(work, work);
  queues.set(name, next.catch(() => {}));
  return next;
}
const withSession = <T>(work: () => Promise<T>): Promise<T> => alone(SESSION_KEY, work);

// Never a plain write: another tab may have new tokens by now.
export const updateSession = (id: string, change: Partial<Session>): Promise<boolean> => withSession(async () => {
  const session = readSession();
  if (session?.user.id !== id) return false;
  writeSession({ ...session, ...change });
  return true;
});

let onEnded: (() => void) | null = null;
// sign-in.ts asks to hear when the service says that the session is over.
export function whenSessionEnded(handler: () => void): void { onEnded = handler; }

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(signInUrl + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(WAIT),
  });
}

const tokensOf = ({ accessToken, refreshToken, expiresIn, user }: Tokens): Pick<Session, 'access' | 'refresh' | 'until' | 'user'> => ({
  access: accessToken, refresh: refreshToken, until: Date.now() + expiresIn * 1000,
  user: { id: user.id, email: user.email ?? '', kinds: (user.providers ?? []).map(({ kind }) => kind) },
});
const areTokens = (data: Partial<Tokens> | undefined): data is Tokens =>
  Boolean(data?.accessToken && data.refreshToken && data.expiresIn && data.user?.id);

// A token of this person that works now, or null when they are not signed in here anymore. Throws when the service can't
// be reached: that says nothing about the session. `refused`: a token that did not work.
export async function accessToken(id: string, refused = ''): Promise<string | null> {
  const works = ({ access, until }: Session): boolean => access !== refused && until - Date.now() > EARLY;
  const isTheirs = (session: Session | null): session is Session => {
    if (session?.user.id !== id) return false;
    if (session.ended) onEnded?.();
    return !session.ended;
  };
  const now = readSession();
  if (!isTheirs(now)) return null;
  if (works(now)) return now.access;
  return withSession(async () => {
    const session = readSession();
    if (!isTheirs(session)) return null;
    if (works(session)) return session.access;
    try {
      const response = await post('/v1/token/refresh', { refreshToken: session.refresh });
      if (response.status === 401) {
        writeSession({ ...session, access: '', refresh: '', until: 0, ended: true });
        onEnded?.();
        return null;
      }
      const { data } = await response.json() as { data?: Partial<Tokens> };
      if (!response.ok || !areTokens(data)) throw new TypeError('The sign-in service did not answer.');
      const tokens = tokensOf(data);
      writeSession({ ...session, ...tokens });
      return tokens.access;
    } catch (error) {
      if (session.access !== refused && session.until > Date.now()) return session.access;
      throw error;
    }
  });
}

const noAccess = (): Response => new Response(JSON.stringify({ error: 'Your sign-in has ended. Sign in again.' }), { status: 401, headers: { 'Content-Type': 'application/json' } });

// A server that refuses new tokens too, by its address, and until when not to ask for more of them.
const refusing = new Map<string, number>();

// fetch() as this person. A token that ran out is replaced once.
export async function personFetch(id: string, url: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return fetch(url, { ...init, headers, credentials: 'omit' });
  };
  const { origin } = new URL(url);
  const token = await accessToken(id);
  if (!token) return noAccess();
  const response = await send(token);
  if (response.status !== 401 || (refusing.get(origin) ?? 0) > Date.now()) return response;
  const next = await accessToken(id, token);
  if (!next) return noAccess();
  const again = await send(next);
  if (again.status === 401) refusing.set(origin, Date.now() + EARLY);
  return again;
}

// Asks the sign-in service. `as`: the ID of the person who asks. Throws when it can't be reached.
export async function askService<T = object>(path: string, { method = 'POST', body, as }: { method?: string; body?: unknown; as?: string } = {}): Promise<Answer<T>> {
  const init: RequestInit = {
    method, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(WAIT),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  };
  const response = await (as ? personFetch(as, signInUrl + path, init) : fetch(signInUrl + path, init));
  const { data } = await response.json().catch(() => ({})) as { data?: Answer<T>['data'] };
  return { ok: response.ok, status: response.status, data: data ?? {} as Answer<T>['data'] };
}

// Ends a session at the service. When it can't be reached, the session ends by itself after some days.
export async function revoke(refreshToken: string): Promise<void> {
  if (!refreshToken) return;
  try { await askService('/v1/token/revoke', { body: { refreshToken } }); } catch { /* See above. */ }
}

export const isSignIn = (data: Partial<Tokens>): data is Tokens => areTokens(data);

// Keeps a new sign-in. Someone who is signed in here already, or whose goals wait here, must be the same person:
// 'other' if not, and then the new sign-in ends and nothing changes. 'full': the browser does not store it.
export async function keepSignIn(tokens: Tokens): Promise<'kept' | 'other' | 'full'> {
  let old = '';
  const kept = await withSession(async () => {
    const before = readSession();
    if (before && before.user.id !== tokens.user.id) return 'other';
    try { writeSession({ ...(before ?? { workspace: '' }), ...tokensOf(tokens), ended: undefined }); } catch { return 'full'; }
    old = before?.refresh ?? '';
    return 'kept';
  });
  await revoke(kept === 'kept' ? old : tokens.refreshToken);
  return kept;
}

// Where this browser keeps the goals of one person.
export const copiesOf = (id: string): string => `goaal.cloud.${id}.`;

// Signs this person out here, and removes every copy of their goals. Answers with the refresh token, to revoke it.
export const removeSession = (id: string): Promise<string> => withSession(async () => {
  const session = readSession();
  if (session?.user.id !== id) return '';
  held = null;
  localStorage.removeItem(SESSION_KEY);
  for (const key of Object.keys(localStorage)) if (key.startsWith(copiesOf(id))) localStorage.removeItem(key);
  return session.refresh;
});
