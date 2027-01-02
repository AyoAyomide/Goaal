// Sign in with Google: verifies Google OAuth ID tokens directly against Google's JWKS.
// The page gets a code from Google (Authorization Code with PKCE), and only this service can turn it into a token: that
// takes GOOGLE_CLIENT_SECRET, and the secret that the page made before it went to Google.
import { MAX_NAME_LENGTH } from '../../constants/index.ts';
import type { ServiceConfigShape } from '../../constants/config.ts';
import { fromBase64Url } from '../../helpers/@crypto.ts';
import { verifyJwt } from '../../helpers/@jwt.ts';
import { logger } from '../../helpers/@logger.ts';
import { isEmail, nameOf } from '../../helpers/@rules.ts';
import type { GoogleAnswer, GoogleIdentity, PublicJwk, StoreResult } from '../../types/_interface.ts';

const KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const CACHE_TTL_MS = 10 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 30_000;
const FETCH_TIMEOUT_MS = 5000;
const INVALID = { status: 401, errors: 'invalid google token' } as const;
const UNREACHED = { status: 502, errors: 'could not reach google' } as const;
const NOT_SET_UP = { status: 503, errors: 'google sign-in is not configured' } as const;

let cachedKeys: { fetchedAt: number; keys: PublicJwk[] } | undefined;
let inFlight: Promise<StoreResult<PublicJwk[]>> | undefined;

export function clearGoogleKeysCache(): void {
  cachedKeys = undefined;
  inFlight = undefined;
}

function kidOf(token: string): string | undefined {
  try {
    const headerB64 = token.split('.')[0];
    if (!headerB64) return undefined;
    const header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerB64))) as { kid?: unknown };
    return typeof header.kid === 'string' && header.kid !== '' ? header.kid : undefined;
  } catch {
    return undefined;
  }
}

async function fetchGoogleJwks(forceRefresh = false): Promise<StoreResult<PublicJwk[]>> {
  if (!forceRefresh && cachedKeys && Date.now() - cachedKeys.fetchedAt < CACHE_TTL_MS) {
    return { status: 200, data: cachedKeys.keys };
  }
  if (!inFlight) {
    const pending = (async (): Promise<StoreResult<PublicJwk[]>> => {
      let res: Response;
      try {
        res = await fetch(KEYS_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      } catch {
        return { status: 502, errors: 'could not reach google' };
      }
      if (!res.ok) return { status: 502, errors: 'could not reach google' };
      const body = (await res.json().catch(() => ({}))) as { keys?: PublicJwk[] };
      if (!Array.isArray(body.keys)) return { status: 502, errors: 'could not reach google' };
      cachedKeys = { fetchedAt: Date.now(), keys: body.keys };
      return { status: 200, data: body.keys };
    })();
    inFlight = pending;
    void pending.finally(() => { if (inFlight === pending) inFlight = undefined; });
  }
  return inFlight;
}

// Trades the code for Google's ID token. A code works once, and only with the secrets of the page that asked for it.
export async function useGoogleCode(config: ServiceConfigShape, { code, codeVerifier, redirectUri }: GoogleAnswer): Promise<StoreResult<{ idToken: string }>> {
  if (!config.google) return NOT_SET_UP;
  const { clientId, clientSecret } = config.google;
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: redirectUri,
        client_id: clientId, client_secret: clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch { return UNREACHED; }
  const answer = await response.json().catch(() => null) as { id_token?: unknown; error?: unknown } | null;
  if (response.ok && typeof answer?.id_token === 'string') return { status: 200, data: { idToken: answer.id_token } };
  if (answer?.error === 'invalid_grant') return { status: 401, errors: 'invalid google code' };
  // Such as a wrong GOOGLE_CLIENT_SECRET. Google's word for it has nothing about the person.
  logger.error({ route: 'signin/google', error: `google refused the code: ${typeof answer?.error === 'string' ? answer.error.slice(0, 40) : response.status}` });
  return UNREACHED;
}

export async function checkGoogleToken(config: ServiceConfigShape, token: string): Promise<StoreResult<GoogleIdentity>> {
  const audience = config.google?.clientId;
  if (!audience) return NOT_SET_UP;

  const tokenKid = kidOf(token);
  const first = await fetchGoogleJwks(false);
  if (!first.data) return { status: first.status, errors: first.errors };

  let payload: Record<string, unknown> | undefined;
  try {
    ({ payload } = await verifyJwt(token, first.data, { audience }));
  } catch {
    // Only refresh JWKS if the token's kid is absent from cache AND the refresh cooldown has elapsed.
    const unknownKid = tokenKid !== undefined && cachedKeys !== undefined && !cachedKeys.keys.some(k => k.kid === tokenKid);
    const cooledDown = cachedKeys !== undefined && Date.now() - cachedKeys.fetchedAt >= REFRESH_COOLDOWN_MS;
    if (unknownKid && cooledDown) {
      const refreshed = await fetchGoogleJwks(true);
      if (!refreshed.data) return { status: refreshed.status, errors: refreshed.errors };
      try {
        ({ payload } = await verifyJwt(token, refreshed.data, { audience }));
      } catch { /* Refused below. */ }
    }
  }
  if (!payload || !ISSUERS.includes(String(payload.iss))) return INVALID;
  const { sub, email, name, iat, exp, hd } = payload;
  if (!isEmail(email) || (payload.email_verified !== true && payload.email_verified !== 'true')) {
    return { status: 403, errors: 'confirm your email first' };
  }
  return {
    status: 200,
    data: {
      subject: String(sub),
      email,
      // Google only guarantees current ownership of the email when Google hosts mail for it (Gmail or Workspace).
      isOwner: /@(gmail|googlemail)\.com$/i.test(email) || (typeof hd === 'string' && hd !== ''),
      displayName: nameOf(name, MAX_NAME_LENGTH) || undefined,
      checkedAt: Number(iat) * 1000,
      expiresAt: Number(exp) * 1000,
    },
  };
}
