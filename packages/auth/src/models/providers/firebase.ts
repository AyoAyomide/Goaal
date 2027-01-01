// Firebase Auth provider via the Identity Toolkit REST API.
// This is the ONLY file in packages/auth that knows about Firebase.
// Works against both production Firebase Auth and the Firebase Auth emulator
// when FIREBASE_EMULATOR_HOST is configured.
import { logger } from '../../helpers/@logger.ts';
import type { ServiceConfigShape } from '../../constants/config.ts';
import { PROVIDER } from '../../types/_enums.ts';
import type { ProviderIdentity, StoreResult } from '../../types/_interface.ts';

export interface FirebaseSignInResult {
  identity: ProviderIdentity;
  firebaseIdToken: string;
}

const FIREBASE_TIMEOUT = 15_000;
const IDENTITY_TOOLKIT_PROD = 'https://identitytoolkit.googleapis.com/v1';

function baseUrlOf(config: ServiceConfigShape): string {
  const emulator = config.firebase.emulatorHost;
  if (!emulator) return IDENTITY_TOOLKIT_PROD;
  const normalized = /^https?:\/\//i.test(emulator) ? emulator : `http://${emulator}`;
  return `${normalized.replace(/\/+$/, '')}/identitytoolkit.googleapis.com/v1`;
}

function mapFirebaseError(raw: string): { status: number; message: string } {
  const code = raw.split(':')[0]!.trim();
  switch (code) {
    case 'EMAIL_EXISTS':
      return { status: 409, message: 'an account with this email already exists' };
    case 'EMAIL_NOT_FOUND':
      return { status: 404, message: 'invalid credentials' };
    case 'INVALID_PASSWORD':
    case 'INVALID_LOGIN_CREDENTIALS':
    case 'INVALID_ID_TOKEN':
    case 'TOKEN_EXPIRED':
    case 'USER_DISABLED':
    case 'USER_NOT_FOUND':
    case 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN':
      return { status: 401, message: 'invalid credentials' };
    case 'WEAK_PASSWORD':
      return { status: 400, message: 'password is too weak' };
    case 'INVALID_EMAIL':
      return { status: 400, message: 'invalid email address' };
    case 'INVALID_OOB_CODE':
    case 'EXPIRED_OOB_CODE':
      return { status: 400, message: 'invalid or expired code' };
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
      return { status: 429, message: 'too many attempts; try again later' };
    default:
      return { status: 400, message: 'firebase sign-in failed' };
  }
}

async function firebasePost<T>(
  config: ServiceConfigShape,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<StoreResult<T>> {
  if (!config.firebase.configured || !config.firebase.apiKey) {
    return { status: 503, errors: 'firebase sign-in is not configured' };
  }
  const url = `${baseUrlOf(config)}/${endpoint}?key=${encodeURIComponent(config.firebase.apiKey)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FIREBASE_TIMEOUT),
    });
  } catch {
    return { status: 502, errors: 'could not reach firebase auth' };
  }

  let data: Record<string, unknown>;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    return { status: 502, errors: 'invalid response from firebase auth' };
  }

  // It did not say no: what was asked may have happened.
  if (response.status >= 500) return { status: 502, errors: 'firebase auth has a problem' };
  if (!response.ok) {
    const errorObj = data.error as { message?: string } | undefined;
    const mapped = mapFirebaseError(errorObj?.message ?? 'UNKNOWN');
    return { status: mapped.status, errors: mapped.message };
  }

  return { status: 200, data: data as T };
}

interface FirebaseUser {
  localId?: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  // Milliseconds.
  passwordUpdatedAt?: number;
  // Seconds, as text.
  validSince?: string;
}

// Null: Firebase did not say who this is.
function toIdentity(data: FirebaseUser): ProviderIdentity | null {
  if (!data.localId) return null;
  const passwordChangedAt = Math.max(Number(data.passwordUpdatedAt) || 0, (Number(data.validSince) || 0) * 1000);
  return {
    providerKey: PROVIDER.firebase,
    kind: PROVIDER.firebase,
    subject: data.localId,
    email: data.email,
    emailVerified: data.emailVerified === true,
    displayName: data.displayName,
    ...(passwordChangedAt ? { passwordChangedAt } : {}),
  };
}

// Firebase can answer 200 and still want a second factor or a confirmation. Then there is no token, or no user ID, and
// nobody is signed in. What it knows about the account comes from the account itself.
async function finishSignIn(
  config: ServiceConfigShape,
  answer: StoreResult<{ localId?: string; idToken?: string }>,
): Promise<StoreResult<FirebaseSignInResult>> {
  if (answer.status !== 200 || !answer.data) return { status: answer.status === 404 ? 401 : answer.status, errors: answer.errors };
  const { localId, idToken } = answer.data;
  if (!localId || !idToken) return { status: 401, errors: 'sign-in was not finished: this account needs another step' };
  const found = await firebaseLookupIdToken(config, idToken);
  if (found.status !== 200 || !found.data) return { status: found.status, errors: found.errors };
  if (found.data.subject !== localId) return { status: 401, errors: 'invalid firebase token' };
  return { status: 200, data: { identity: found.data, firebaseIdToken: idToken } };
}

// `hasAccount`: nothing was made. Nobody outside may hear that.
export async function firebaseSignUp(
  config: ServiceConfigShape,
  email: string,
  password: string,
  displayName?: string,
): Promise<StoreResult<{ hasAccount: boolean; firebaseIdToken: string }>> {
  const created = await firebasePost<{ idToken?: string }>(config, 'accounts:signUp', {
    email,
    password,
    ...(displayName ? { displayName } : {}),
    returnSecureToken: true,
  });
  const hasAccount = created.status === 409;
  if (created.status !== 200 && !hasAccount) return { status: created.status, errors: created.errors };
  return { status: 200, data: { hasAccount, firebaseIdToken: created.data?.idToken ?? '' } };
}

export async function firebaseSignInWithPassword(
  config: ServiceConfigShape,
  email: string,
  password: string,
): Promise<StoreResult<FirebaseSignInResult>> {
  return finishSignIn(config, await firebasePost(config, 'accounts:signInWithPassword', {
    email,
    password,
    returnSecureToken: true,
  }));
}

export async function firebaseSignInWithGoogle(
  config: ServiceConfigShape,
  googleIdToken: string,
  requestUri?: string,
  nonce?: string,
): Promise<StoreResult<FirebaseSignInResult>> {
  return finishSignIn(config, await firebasePost(config, 'accounts:signInWithIdp', {
    // Google puts the hash of the nonce in its token. Firebase checks that this is the same one.
    postBody: new URLSearchParams({ id_token: googleIdToken, providerId: 'google.com', ...(nonce ? { nonce } : {}) }).toString(),
    requestUri: requestUri ?? config.appUrl,
    returnIdpCredential: true,
    returnSecureToken: true,
  }));
}

export async function firebaseLookupIdToken(
  config: ServiceConfigShape,
  idToken: string,
): Promise<StoreResult<ProviderIdentity>> {
  const result = await firebasePost<{ users?: FirebaseUser[] }>(config, 'accounts:lookup', { idToken });
  if (result.status !== 200) return { status: result.status, errors: result.errors ?? 'invalid firebase token' };
  const identity = result.data?.users?.[0] && toIdentity(result.data.users[0]);
  return identity ? { status: 200, data: identity } : { status: 401, errors: 'invalid firebase token' };
}

export async function firebaseSendEmailVerification(
  config: ServiceConfigShape,
  firebaseIdToken: string,
): Promise<StoreResult<{ sent: boolean }>> {
  const result = await firebasePost(config, 'accounts:sendOobCode', {
    requestType: 'VERIFY_EMAIL',
    idToken: firebaseIdToken,
  });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
  return { status: 200, data: { sent: true } };
}

export async function firebaseConfirmEmail(
  config: ServiceConfigShape,
  oobCode: string,
): Promise<StoreResult<{ email?: string }>> {
  const result = await firebasePost<{ email?: string }>(config, 'accounts:update', {
    oobCode,
  });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
  return { status: 200, data: { email: result.data?.email } };
}

export async function firebaseSendPasswordReset(
  config: ServiceConfigShape,
  email: string,
): Promise<StoreResult<{ sent: boolean }>> {
  const result = await firebasePost(config, 'accounts:sendOobCode', {
    requestType: 'PASSWORD_RESET',
    email,
  });
  if (result.status >= 500) return { status: result.status, errors: result.errors };
  // Nobody may find out here who has an account. Firebase refuses some things only for an address that has one, such as
  // too many of these emails.
  if (result.status !== 200 && result.status !== 404) logger.error({ route: 'password reset', error: `email not sent: ${result.status} ${result.errors ?? ''}` });
  return { status: 200, data: { sent: true } };
}

export async function firebaseConfirmPasswordReset(
  config: ServiceConfigShape,
  oobCode: string,
  newPassword: string,
): Promise<StoreResult<{ reset: boolean; email?: string }>> {
  const result = await firebasePost<{ email?: string }>(config, 'accounts:resetPassword', {
    oobCode,
    newPassword,
  });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
  return { status: 200, data: { reset: true, email: result.data?.email } };
}

export async function firebaseDeleteAccount(
  config: ServiceConfigShape,
  firebaseIdToken: string,
): Promise<StoreResult<{ deleted: boolean }>> {
  const result = await firebasePost(config, 'accounts:delete', { idToken: firebaseIdToken });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
  return { status: 200, data: { deleted: true } };
}
