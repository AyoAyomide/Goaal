// Email and password flows: accounts in AuthStore (ownAccounts.ts) and emails over SMTP.
import { hashToken, randomToken } from '../../helpers/@crypto.ts';
import { logger } from '../../helpers/@logger.ts';
import { hashPassword, isPassword } from '../../helpers/@password.ts';
import type { ServiceConfigShape } from '../../constants/config.ts';
import type { StoreResult } from '../../types/_interface.ts';
import type { authStoreOf } from '../account/index.ts';
import type { TokenBundle } from '../account/authStore.ts';
import { sendAccountEmail } from '../mail/index.ts';

type Store = ReturnType<typeof authStoreOf>;

const WRONG = { status: 401, errors: 'invalid credentials' } as const;
const OLD_LINK = { status: 400, errors: 'invalid or expired code' } as const;

export async function goaalSignUp(config: ServiceConfigShape, store: Store, email: string, password: string, displayName?: string): Promise<string | null> {
  return store.signUpHere(email, await hashPassword(password, config.passwords), displayName, Date.now() + config.confirmLinkMs);
}

// Uniform 401 when credentials are wrong or the email only has an unconfirmed sign-up.
export async function goaalSignIn(config: ServiceConfigShape, store: Store, email: string, password: string): Promise<StoreResult<TokenBundle>> {
  const { hash } = await store.passwordHere(email);
  if (!await isPassword(password, hash, config.passwords) || !hash) return WRONG;
  await store.endPasswordTry(email, true);
  return await store.signInWithPassword(email, hash) as StoreResult<TokenBundle>;
}

export async function goaalSendConfirm(config: ServiceConfigShape, store: Store, signUpId: string): Promise<StoreResult<{ sent: boolean }>> {
  const code = randomToken();
  const email = await store.saveSignUpCode(await hashToken(code), 'confirm', signUpId, Date.now() + config.confirmLinkMs);
  return email ? sendAccountEmail(config, 'confirm', email, code) : WRONG;
}

export async function goaalConfirmEmail(store: Store, code: string): Promise<StoreResult<{ email?: string }>> {
  const email = await store.confirmHere(await hashToken(code));
  return email ? { status: 200, data: { email } } : OLD_LINK;
}

// Never reveals whether the email has an account.
export async function goaalSendReset(config: ServiceConfigShape, store: Store, email: string): Promise<StoreResult<{ sent: boolean }>> {
  const code = randomToken();
  const to = await store.saveResetCode(await hashToken(code), email, Date.now() + config.resetLinkMs);
  if (!to) return { status: 200, data: { sent: true } };
  const sent = await sendAccountEmail(config, 'reset', to, code);
  if (sent.status !== 200) logger.error({ route: 'password reset', error: `email not sent: ${sent.errors}` });
  return sent;
}

export async function goaalConfirmReset(config: ServiceConfigShape, store: Store, code: string, password: string): Promise<StoreResult<{ reset: boolean; email?: string }>> {
  const hash = await hashToken(code);
  // Check the code first because hashing is expensive.
  if (!await store.isResetCode(hash)) return OLD_LINK;
  const email = await store.resetHere(hash, await hashPassword(password, config.passwords));
  return email ? { status: 200, data: { reset: true, email } } : OLD_LINK;
}
