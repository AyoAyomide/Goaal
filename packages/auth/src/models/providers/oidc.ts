// Generic OpenID Connect provider configured solely by issuer URL, client ID and secret.
// Uses OIDC Discovery, Authorization Code Flow with PKCE (S256), and JWKS signature checks.
import type { ServiceConfigShape } from '../../constants/config.ts';
import { pkceChallenge } from '../../helpers/@crypto.ts';
import { verifyJwt } from '../../helpers/@jwt.ts';
import { PROVIDER } from '../../types/_enums.ts';
import type { ProviderIdentity, PublicJwk, StoreResult } from '../../types/_interface.ts';

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

// As a form field, which is how the standard wants the ID and the secret in the header.
const formEncoded = (text: string): string => new URLSearchParams({ v: text }).toString().slice(2);

const discoveryCache = new Map<string, { doc: OidcDiscoveryDoc; fetchedAt: number }>();
const jwksCache = new Map<string, { keys: PublicJwk[]; fetchedAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function clearOidcCaches(): void {
  discoveryCache.clear();
  jwksCache.clear();
}

export async function discoverOidc(issuer: string): Promise<StoreResult<OidcDiscoveryDoc>> {
  const clean = issuer.replace(/\/+$/, '');
  const cached = discoveryCache.get(clean);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { status: 200, data: cached.doc };
  }

  let response: Response;
  try {
    response = await fetch(`${clean}/.well-known/openid-configuration`);
  } catch {
    return { status: 502, errors: 'could not reach openid discovery endpoint' };
  }
  if (!response.ok) {
    return { status: 502, errors: 'openid discovery failed' };
  }

  let doc: Partial<OidcDiscoveryDoc>;
  try {
    doc = (await response.json()) as Partial<OidcDiscoveryDoc>;
  } catch {
    return { status: 502, errors: 'invalid openid discovery document' };
  }

  if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    return { status: 502, errors: 'incomplete openid discovery document' };
  }

  const full = doc as OidcDiscoveryDoc;
  discoveryCache.set(clean, { doc: full, fetchedAt: Date.now() });
  return { status: 200, data: full };
}

async function fetchJwks(jwksUri: string, forceRefresh = false): Promise<StoreResult<PublicJwk[]>> {
  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { status: 200, data: cached.keys };
  }

  let response: Response;
  try {
    response = await fetch(jwksUri);
  } catch {
    return { status: 502, errors: 'could not reach openid jwks endpoint' };
  }
  if (!response.ok) return { status: 502, errors: 'failed to fetch openid jwks' };

  let data: { keys?: PublicJwk[] };
  try {
    data = (await response.json()) as { keys?: PublicJwk[] };
  } catch {
    return { status: 502, errors: 'invalid openid jwks document' };
  }

  if (!Array.isArray(data.keys)) return { status: 502, errors: 'invalid openid jwks document' };
  jwksCache.set(jwksUri, { keys: data.keys, fetchedAt: Date.now() });
  return { status: 200, data: data.keys };
}

export async function buildOidcAuthorizeUrl(
  config: ServiceConfigShape,
  params: { state: string; codeVerifier: string; nonce: string; redirectUri: string; again?: boolean },
): Promise<StoreResult<{ authorizeUrl: string; state: string }>> {
  if (!config.oidc.configured || !config.oidc.issuer || !config.oidc.clientId) {
    return { status: 503, errors: 'openid provider is not configured' };
  }
  const discovered = await discoverOidc(config.oidc.issuer);
  if (discovered.status !== 200 || !discovered.data) {
    return { status: discovered.status, errors: discovered.errors };
  }

  const challenge = await pkceChallenge(params.codeVerifier);
  const url = new URL(discovered.data.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.oidc.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', config.oidc.scopes);
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', params.nonce);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.again) url.searchParams.set('prompt', 'login');
  // The service can sign someone in again without asking anything. With this it must also say when it last asked.
  url.searchParams.set('max_age', String(params.again ? 0 : Math.floor(config.refreshTokenMs / 1000)));

  return { status: 200, data: { authorizeUrl: url.toString(), state: params.state } };
}

export async function exchangeOidcCode(
  config: ServiceConfigShape,
  params: { code: string; codeVerifier: string; nonce: string; redirectUri: string },
): Promise<StoreResult<ProviderIdentity>> {
  if (!config.oidc.configured || !config.oidc.issuer || !config.oidc.clientId) {
    return { status: 503, errors: 'openid provider is not configured' };
  }
  const discovered = await discoverOidc(config.oidc.issuer);
  if (discovered.status !== 200 || !discovered.data) {
    return { status: discovered.status, errors: discovered.errors };
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  const { clientId, clientSecret } = config.oidc;
  // A service that does not say what it accepts takes the header: that is the default of the standard.
  if (clientSecret && !discovered.data.token_endpoint_auth_methods_supported?.includes('client_secret_post')) {
    headers.Authorization = `Basic ${btoa(`${formEncoded(clientId)}:${formEncoded(clientSecret)}`)}`;
  } else {
    form.set('client_id', clientId);
    if (clientSecret) form.set('client_secret', clientSecret);
  }

  let response: Response;
  try {
    response = await fetch(discovered.data.token_endpoint, {
      method: 'POST',
      headers,
      body: form.toString(),
    });
  } catch {
    return { status: 502, errors: 'could not reach openid token endpoint' };
  }

  let tokens: { id_token?: string; error?: string };
  try {
    tokens = (await response.json()) as { id_token?: string; error?: string };
  } catch {
    return { status: 502, errors: 'invalid openid token response' };
  }
  if (!response.ok || !tokens.id_token) {
    return { status: 401, errors: 'openid code exchange failed' };
  }

  const jwks = await fetchJwks(discovered.data.jwks_uri);
  if (jwks.status !== 200 || !jwks.data) {
    return { status: jwks.status, errors: jwks.errors };
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await verifyJwt(tokens.id_token, jwks.data, {
      issuer: discovered.data.issuer,
      audience: config.oidc.clientId,
      nonce: params.nonce,
    })).payload;
  } catch {
    // Retry once with fresh JWKS in case the provider rotated keys.
    const refreshed = await fetchJwks(discovered.data.jwks_uri, true);
    if (refreshed.status !== 200 || !refreshed.data) {
      return { status: 401, errors: 'invalid openid id_token' };
    }
    try {
      payload = (await verifyJwt(tokens.id_token, refreshed.data, {
        issuer: discovered.data.issuer,
        audience: config.oidc.clientId,
        nonce: params.nonce,
      })).payload;
    } catch {
      return { status: 401, errors: 'invalid openid id_token' };
    }
  }

  const issuerKey = discovered.data.issuer.replace(/\/+$/, '');
  return {
    status: 200,
    data: {
      providerKey: `oidc:${issuerKey}`,
      kind: PROVIDER.oidc,
      subject: String(payload.sub),
      email: typeof payload.email === 'string' ? payload.email : undefined,
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      displayName: typeof payload.name === 'string' ? payload.name : undefined,
      // 0: it did not say, so nobody knows how long ago that was.
      checkedAt: typeof payload.auth_time === 'number' && payload.auth_time > 0 ? payload.auth_time * 1000 : 0,
    },
  };
}
