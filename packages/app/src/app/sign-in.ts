// The cards about sign-in on the hosted site: which one shows, and what their buttons do. SignInCard.vue shows them.
// The goals open in open-account.ts, the account of someone who signed in is in account.ts, and the approval of a
// computer in connect-computer.ts.
//
// In one browser one person is signed in, so the forms only show to someone who is not, or to check that it is still the
// same person.
import { reactive } from 'vue';
import type { MessageKey } from '../i18n/index.ts';
import { person, signInUrl } from '../local-api.ts';
import { askService, isSignIn, keepSignIn, readSession, revoke, whenSessionEnded } from './session.ts';
import type { Answer, Tokens } from './session.ts';
import { pageUrl, rememberHash, saveTrip, setNext } from './sign-in-address.ts';
import type { Why } from './sign-in-address.ts';

export type SignInView = '' | 'in' | 'up' | 'check' | 'forgot' | 'new-password' | 'wait' | 'done' | 'old-link' | 'opening'
  | 'not-kept' | 'again' | 'prove' | 'computer' | 'delete' | 'deleted';

export interface Problem { key: MessageKey; vars?: Record<string, string | number> }

export const signIn = reactive({
  view: '' as SignInView,
  // What the service has: null until it answered.
  ways: null as { email: boolean; google: string } | null,
  busy: false,
  problem: null as Problem | null,
  // Good news above a form, or on the `done` card.
  note: '' as MessageKey | '',
  email: '',
  // Why the email on the `check` card was sent.
  check: 'sign-up' as 'sign-up' | 'unconfirmed' | 'forgot',
  sentAgain: false,
});

export const canSignIn = Boolean(signInUrl) && !person;

// What `send again` needs, and the code of a new password. Only in memory, and gone with the card.
let typed = { email: '', password: '' };
let emailToken = '';
let resetCode = '';

export const OFFLINE: Problem = { key: 'problem.offline' };
export const FAILED: Problem = { key: 'problem.failed' };

export function show(view: SignInView, { problem = null, note = '' }: { problem?: Problem | null; note?: MessageKey | '' } = {}): void {
  Object.assign(signIn, { view, problem, note, sentAgain: false });
  if (view !== 'check') { typed = { email: '', password: '' }; emailToken = ''; }
  if (view !== 'new-password') resetCode = '';
  if (['in', 'up', 'again', 'prove', 'delete'].includes(view) && !signIn.ways) void loadWays();
}

// Runs the work of a button, once at a time.
export async function busy(work: () => Promise<void>): Promise<void> {
  if (signIn.busy) return;
  Object.assign(signIn, { busy: true, problem: null, sentAgain: false });
  try { await work(); } catch { signIn.problem = OFFLINE; } finally { signIn.busy = false; }
}

interface Status { email?: boolean; google: { clientId: string } | null }

export async function loadWays(): Promise<void> {
  try {
    const { ok, data } = await askService<Status>('/v1/status', { method: 'GET' });
    if (!ok) throw new Error('No status.');
    signIn.ways = { email: Boolean(data.email), google: data.google?.clientId ?? '' };
  } catch { signIn.problem = OFFLINE; }
}

export function openSignIn(): void { if (canSignIn) show('in'); }
export function closeSignIn(): void {
  setNext({ cli: undefined });
  show('');
}

// Opens the page again, as whoever is signed in now. What they were doing is in the address or in next().
export const reopen = (): void => location.reload();

// What someone else hears who signs in where the goals of another person are.
const other = (): Problem => ({ key: 'problem.otherPerson', vars: { email: readSession()?.user.email ?? '' } });

// A sign-in worked. `then`: only after they showed that they are the same person.
export async function finish(tokens: Tokens, why: Why, then?: (tokens: Tokens) => Promise<void>): Promise<void> {
  const before = readSession();
  if (why !== 'sign-in' && !before) {
    // Signed out in another tab.
    await revoke(tokens.sessionId);
    return reopen();
  }
  const kept = await keepSignIn(tokens);
  if (kept === 'full') return void (signIn.problem = { key: 'problem.storage' });
  if (kept === 'other') {
    const view = why === 'sign-in' ? (before?.ended ? 'again' : 'done') : why === 'prove' ? 'prove' : why === 'delete' ? 'delete' : 'again';
    return show(view, { problem: other() });
  }
  // The page goes on with the new tokens.
  if (then) return then(tokens);
  reopen();
}

const refusal = ({ status, data }: Answer<Tokens & { retryAfterSeconds: number }>): Problem => {
  if (status === 401) return { key: 'problem.wrong' };
  if (status === 429) return data.retryAfterSeconds ? { key: 'problem.wait', vars: { minutes: Math.ceil(data.retryAfterSeconds / 60) } } : { key: 'problem.tooMany' };
  if (status === 400) return { key: 'problem.check' };
  return FAILED;
};

export const submitSignIn = (email: string, password: string, why: Why, then?: (tokens: Tokens) => Promise<void>): Promise<void> => busy(async () => {
  const answer = await askService<Tokens & { retryAfterSeconds: number }>('/v1/signin', { body: { email, password } });
  if (answer.ok && isSignIn(answer.data)) return finish(answer.data, why, then);
  signIn.problem = answer.ok ? FAILED : refusal(answer);
});

export const submitSignUp = (email: string, password: string): Promise<void> => busy(async () => {
  const answer = await askService<{ checkEmail: boolean } & Tokens & { retryAfterSeconds: number }>('/v1/signup', { body: { email, password } });
  if (!answer.ok) return void (signIn.problem = refusal(answer));
  Object.assign(signIn, { email, check: 'sign-up' });
  show('check');
  typed = { email, password };
  emailToken = answer.data.emailToken ?? '';
});

export const submitForgot = (email: string): Promise<void> => busy(async () => {
  const answer = await askService<Tokens & { retryAfterSeconds: number }>('/v1/password/reset/send', { body: { email } });
  if (!answer.ok) return void (signIn.problem = refusal(answer));
  Object.assign(signIn, { email, check: 'forgot' });
  show('check');
});

export const sendAgain = (): Promise<void> => busy(async () => {
  if (signIn.check === 'forgot') {
    const { ok } = await askService('/v1/password/reset/send', { body: { email: signIn.email } });
    if (ok) signIn.sentAgain = true;
    else signIn.problem = FAILED;
    return;
  }
  if (emailToken) {
    const { ok, status } = await askService('/v1/email/verify/send', { body: { emailToken } });
    if (ok) return void (signIn.sentAgain = true);
    if (status !== 401) return void (signIn.problem = status === 429 ? { key: 'problem.tooMany' } : FAILED);
    // It works for an hour; fall back to /v1/signup when expired.
    emailToken = '';
  }
  // Signing up again sends the email that fits, and never says whether the address has an account.
  const answer = await askService<{ checkEmail: boolean } & Tokens & { retryAfterSeconds: number }>('/v1/signup', { body: typed });
  if (answer.ok) {
    emailToken = answer.data.emailToken ?? '';
    signIn.sentAgain = true;
  } else {
    signIn.problem = answer.status === 429 ? { key: 'problem.tooMany' } : FAILED;
  }
});

export const submitNewPassword = (newPassword: string): Promise<void> => busy(async () => {
  const { ok, status, data } = await askService<{ email: string }>('/v1/password/reset/confirm', { body: { oobCode: resetCode, newPassword } });
  if (ok) return linkWorked('newPassword.done', data.email);
  if (status === 400) return show('old-link');
  signIn.problem = FAILED;
});

function linkWorked(note: MessageKey, email = ''): void {
  if (email) signIn.email = email;
  // Someone who is signed in has no use for the form.
  const session = readSession();
  show(session && !session.ended ? 'done' : session ? 'again' : 'in', { note });
}

// The links in the emails: /auth/action.
export async function openLink(sent: URLSearchParams): Promise<void> {
  const [mode, oobCode] = [sent.get('mode'), sent.get('oobCode') ?? ''];
  if (!oobCode || (mode !== 'verifyEmail' && mode !== 'resetPassword')) return show('old-link');
  if (mode === 'resetPassword') {
    show('new-password');
    resetCode = oobCode;
    return;
  }
  show('wait');
  await confirmEmail(oobCode);
}

let confirmCode = '';
async function confirmEmail(oobCode: string): Promise<void> {
  confirmCode = oobCode;
  await busy(async () => {
    const { ok, status, data } = await askService<{ email: string }>('/v1/email/verify/confirm', { body: { oobCode } });
    if (ok) return linkWorked('check.done', data.email);
    if (status === 400) return show('old-link');
    signIn.problem = FAILED;
  });
}
// Only the `wait` card of a confirmed email can offer this: a code or token of Google works once.
export const confirmAgain = (): Promise<void> => confirmEmail(confirmCode);

const hex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const digest = async (text: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const random = (): string => hex(crypto.getRandomValues(new Uint8Array(32)));

// The page itself goes to Google, so no script of Google runs here. Google sends it back with a code, and only the sign-in
// service can turn that into a sign-in, with what this tab keeps to itself: `verifier`.
export const goGoogle = (why: Why): Promise<void> => busy(async () => {
  const [state, secret, verifier] = [random(), random(), random()];
  const [nonce, challenge] = [hex(await digest(secret)), base64url(await digest(verifier))];
  saveTrip({ state, secret, verifier, why });
  rememberHash();
  const address = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  address.search = new URLSearchParams({
    client_id: signIn.ways!.google, redirect_uri: pageUrl('google'), response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  }).toString();
  location.assign(address);
});

whenSessionEnded(() => {
  // Only the page that shows the goals of this person.
  if (person && signIn.view !== 'again' && signIn.view !== 'deleted') show('again');
});
