// What the page does first when sign-in is on: goes on after Google or the OpenID service, opens a link of the sign-in,
// or opens the goals of someone who just signed in.
import { guestToken, person, signInUrl } from '../local-api.ts';
import { afterDeleteProof } from './account.ts';
import { approveComputer, showComputer } from './connect-computer.ts';
import { openAccount } from './open-account.ts';
import { askService, isSignIn, readSession, SESSION_KEY } from './session.ts';
import type { Tokens } from './session.ts';
import { arrival, next, takeTrip } from './sign-in-address.ts';
import type { Arrival, Why } from './sign-in-address.ts';
import { FAILED, finish, OFFLINE, openLink, reopen, show, signIn } from './sign-in.ts';
import type { Problem } from './sign-in.ts';

const AFTER: Partial<Record<Why, (tokens: Tokens) => Promise<void>>> = { prove: approveComputer, delete: afterDeleteProof };

async function comeBack({ page, sent }: Arrival): Promise<void> {
  const trip = takeTrip();
  const session = readSession();
  const why = trip?.why ?? 'sign-in';
  // Someone who is signed in gets no form, except to show who they are.
  const stop = (problem: Problem): void => {
    const view = !session ? 'in' : session.ended ? 'again' : why === 'prove' || why === 'delete' ? why : 'done';
    show(view, { problem });
  };
  // Another page may have started it, to get this browser into an account of someone else.
  if (!trip?.state || sent.get('state') !== trip.state) return stop({ key: 'problem.notHere' });
  const proof = sent.get(page === 'google' ? 'id_token' : 'code');
  if (!proof) return stop({ key: 'problem.stopped' });
  show('wait');
  try {
    const answer = page === 'google'
      ? await askService<Tokens>('/v1/signin/google', { body: { idToken: proof, nonce: trip.secret } })
      : await askService<Tokens>('/v1/oidc/callback', { body: { code: proof, state: trip.state, browserSecret: trip.secret } });
    if (!answer.ok || !isSignIn(answer.data)) return stop(answer.status === 429 ? { key: 'problem.tooMany' } : FAILED);
    await finish(answer.data, why, AFTER[why]);
  } catch { stop(OFFLINE); }
}

// Another tab signed in or out.
function followSession(): void {
  const atStart = readSession();
  addEventListener('storage', event => {
    if (event.key !== SESSION_KEY && event.key !== null) return;
    const now = readSession();
    if (now?.user.id !== atStart?.user.id || Boolean(now?.workspace) !== Boolean(atStart?.workspace)) {
      if (signIn.view !== 'deleted') reopen();
    } else if (now?.ended && person) show('again');
    else if (now && !now.ended && signIn.view === 'again') reopen();
  });
}

// Whether the app may open too, behind the card.
export async function startSignIn(): Promise<boolean> {
  if (!signInUrl) return true;
  followSession();
  const session = readSession();
  const isOver = Boolean(session?.ended);
  const waits = arrival?.page === 'cli' ? showComputer(arrival.sent.get('code') ?? '') : next().cli !== undefined && !isOver;
  // The goals of this person were never opened here, or a guest started in between.
  if (session && !isOver && (!session.workspace || (guestToken() && !session.guestLater))) {
    void openAccount();
    return false;
  }
  if (arrival?.page === 'google' || arrival?.page === 'callback') void comeBack(arrival);
  else if (arrival?.page === 'action') void openLink(arrival.sent);
  else if (isOver) show('again');
  else if (waits && arrival?.page !== 'cli') showComputer(next().cli!);
  return !isOver;
}
