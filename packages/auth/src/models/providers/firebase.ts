// Firebase Auth provider via the Identity Toolkit REST API.
// This is the ONLY file in packages/auth that knows about Firebase.
// Works against both production Firebase Auth and the Firebase Auth emulator
// when FIREBASE_EMULATOR_HOST is configured.
import type { ServiceConfigShape } from '../../constants/config.ts';
import { PROVIDER } from '../../types/_enums.ts';
import type { ProviderIdentity, StoreResult } from '../../types/_interface.ts';

export interface FirebaseSignInResult {
  identity: ProviderIdentity;
  firebaseIdToken: string;
}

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
    case 'INVALID_PASSWORD':
    case 'INVALID_LOGIN_CREDENTIALS':
    case 'INVALID_ID_TOKEN':
    case 'TOKEN_EXPIRED':
    case 'USER_DISABLED':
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

  if (!response.ok) {
    const errorObj = data.error as { message?: string } | undefined;
    const mapped = mapFirebaseError(errorObj?.message ?? 'UNKNOWN');
    return { status: mapped.status, errors: mapped.message };
  }

  return { status: 200, data: data as T };
}

function toIdentity(data: {
  localId?: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
}): ProviderIdentity {
  return {
    providerKey: PROVIDER.firebase,
    kind: PROVIDER.firebase,
    subject: data.localId ?? '',
    email: data.email,
    emailVerified: Boolean(data.emailVerified),
    displayName: data.displayName,
  };
}

export async function firebaseSignUp(
  config: ServiceConfigShape,
  email: string,
  password: string,
  displayName?: string,
): Promise<StoreResult<FirebaseSignInResult>> {
  const created = await firebasePost<{
    localId: string;
    email?: string;
    idToken: string;
  }>(config, 'accounts:signUp', {
    email,
    password,
    ...(displayName ? { displayName } : {}),
    returnSecureToken: true,
  });
  if (created.status !== 200 || !created.data) return { status: created.status, errors: created.errors };

  return {
    status: 200,
    data: {
      identity: toIdentity({
        localId: created.data.localId,
        email: created.data.email ?? email,
        emailVerified: false,
        displayName,
      }),
      firebaseIdToken: created.data.idToken,
    },
  };
}

export async function firebaseSignInWithPassword(
  config: ServiceConfigShape,
  email: string,
  password: string,
): Promise<StoreResult<FirebaseSignInResult>> {
  const signedIn = await firebasePost<{
    localId: string;
    email?: string;
    displayName?: string;
    idToken: string;
  }>(config, 'accounts:signInWithPassword', {
    email,
    password,
    returnSecureToken: true,
  });
  if (signedIn.status !== 200 || !signedIn.data) return { status: signedIn.status, errors: signedIn.errors };

  // Look up emailVerified status from the account record.
  const lookup = await firebaseLookupIdToken(config, signedIn.data.idToken);
  const verified = lookup.status === 200 && lookup.data ? lookup.data.emailVerified : false;

  return {
    status: 200,
    data: {
      identity: toIdentity({
        localId: signedIn.data.localId,
        email: signedIn.data.email ?? email,
        emailVerified: verified,
        displayName: signedIn.data.displayName,
      }),
      firebaseIdToken: signedIn.data.idToken,
    },
  };
}

export async function firebaseSignInWithGoogle(
  config: ServiceConfigShape,
  googleIdToken: string,
  requestUri?: string,
): Promise<StoreResult<FirebaseSignInResult>> {
  const signedIn = await firebasePost<{
    localId: string;
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
    idToken: string;
  }>(config, 'accounts:signInWithIdp', {
    postBody: `id_token=${encodeURIComponent(googleIdToken)}&providerId=google.com`,
    requestUri: requestUri ?? config.appUrl,
    returnIdpCredential: true,
    returnSecureToken: true,
  });
  if (signedIn.status !== 200 || !signedIn.data) return { status: signedIn.status, errors: signedIn.errors };

  return {
    status: 200,
    data: {
      identity: toIdentity(signedIn.data),
      firebaseIdToken: signedIn.data.idToken,
    },
  };
}

export async function firebaseLookupIdToken(
  config: ServiceConfigShape,
  idToken: string,
): Promise<StoreResult<ProviderIdentity>> {
  const result = await firebasePost<{
    users?: Array<{
      localId: string;
      email?: string;
      emailVerified?: boolean;
      displayName?: string;
    }>;
  }>(config, 'accounts:lookup', { idToken });
  if (result.status !== 200 || !result.data?.users?.length) {
    return { status: result.status === 200 ? 401 : result.status, errors: result.errors ?? 'invalid firebase token' };
  }
  return { status: 200, data: toIdentity(result.data.users[0]!) };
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
): Promise<StoreResult<{ confirmed: boolean; email?: string }>> {
  const result = await firebasePost<{ email?: string; emailVerified?: boolean }>(config, 'accounts:update', {
    oobCode,
  });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
  return { status: 200, data: { confirmed: true, email: result.data?.email } };
}

export async function firebaseSendPasswordReset(
  config: ServiceConfigShape,
  email: string,
): Promise<StoreResult<{ sent: boolean }>> {
  const result = await firebasePost(config, 'accounts:sendOobCode', {
    requestType: 'PASSWORD_RESET',
    email,
  });
  if (result.status !== 200) return { status: result.status, errors: result.errors };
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
