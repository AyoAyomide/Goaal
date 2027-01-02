// Zero-dependency ES256 JWT signing and RS256/ES256 JWT verification using Web Crypto.
// Compatible with packages/server/src/access/token.ts (which verifies ES256/RS256 via JWKS).
import type { PublicJwk } from '../types/_interface.ts';
import { fromBase64Url, randomToken, sha256, toBase64Url } from './@crypto.ts';

export interface StoredSigningKey {
  kid: string;
  privateJwk: JsonWebKey;
  publicJwk: PublicJwk;
  createdAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function generateSigningKeyPair(): Promise<StoredSigningKey> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const kid = `goaal_${randomToken(8)}`;
  const privateJwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const rawPublic = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;

  const publicJwk: PublicJwk = {
    kty: rawPublic.kty ?? 'EC',
    crv: rawPublic.crv,
    x: rawPublic.x,
    y: rawPublic.y,
    kid,
    use: 'sig',
    alg: 'ES256',
  };

  return {
    kid,
    privateJwk: { ...privateJwk, alg: 'ES256', use: 'sig' },
    publicJwk,
    createdAt: Date.now(),
  };
}

export async function keyPairFromPrivateJwk(jwkJson: string): Promise<StoredSigningKey> {
  const parsed = JSON.parse(jwkJson) as JsonWebKey & { kid?: string };
  if (parsed.kty !== 'EC' || parsed.crv !== 'P-256' || !parsed.d || !parsed.x || !parsed.y) {
    throw new Error('AUTH_SIGNING_JWK must be an ES256 (EC P-256) private JWK');
  }
  // Made from the key itself (RFC 7638), so a new key always has a new name. Whoever knows the old one then loads the
  // new one, and does not check new tokens with the old key.
  const kid = `goaal_${toBase64Url(await sha256(JSON.stringify({ crv: parsed.crv, kty: parsed.kty, x: parsed.x, y: parsed.y })))}`;
  const publicJwk: PublicJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: parsed.x,
    y: parsed.y,
    kid,
    use: 'sig',
    alg: 'ES256',
  };
  return { kid, privateJwk: parsed, publicJwk, createdAt: Date.now() };
}

export async function signJwt(
  payload: Record<string, unknown>,
  privateJwk: JsonWebKey,
  kid: string,
): Promise<string> {
  const header = { alg: 'ES256', typ: 'JWT', kid };
  const headerB64 = toBase64Url(encoder.encode(JSON.stringify(header)));
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(signingInput),
  );

  return `${signingInput}.${toBase64Url(signature)}`;
}

export interface VerifyOptions {
  issuer?: string;
  audience?: string;
  nonce?: string;
  clockTolerance?: number;
}

export interface VerifiedJwt {
  header: { alg: string; kid?: string; typ?: string };
  payload: Record<string, unknown>;
}

async function importVerifyKey(jwk: PublicJwk, alg: string): Promise<CryptoKey | null> {
  if (alg === 'ES256' && jwk.kty === 'EC' && jwk.crv === 'P-256') {
    return crypto.subtle.importKey('jwk', jwk as JsonWebKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  }
  if (alg === 'RS256' && jwk.kty === 'RSA') {
    return crypto.subtle.importKey('jwk', jwk as JsonWebKey, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  }
  return null;
}

// Whether a token was made for this nonce. The token has the hash of it. Says nothing about who signed the token: that is
// still to be checked.
export async function hasNonce(token: string, nonce: string | undefined): Promise<boolean> {
  let claims: { nonce?: unknown } = {};
  try { claims = JSON.parse(decoder.decode(fromBase64Url(token.split('.')[1] ?? ''))); } catch { /* Whoever checks the signature refuses it. */ }
  if (!nonce) return claims.nonce === undefined;
  const hash = [...new Uint8Array(await sha256(nonce))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return claims.nonce === hash;
}

export async function verifyJwt(
  token: string,
  jwks: PublicJwk[],
  options: VerifyOptions = {},
): Promise<VerifiedJwt> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  let header: { alg?: string; kid?: string; typ?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decoder.decode(fromBase64Url(headerB64)));
    payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64)));
  } catch {
    throw new Error('Invalid JWT encoding');
  }

  const alg = header.alg;
  if (alg !== 'ES256' && alg !== 'RS256') throw new Error('Unsupported JWT algorithm');

  const candidates = header.kid
    ? jwks.filter(k => !k.kid || k.kid === header.kid)
    : jwks;
  if (!candidates.length) throw new Error('No matching verification key');

  const data = encoder.encode(`${headerB64}.${payloadB64}`);
  const signature = fromBase64Url(sigB64);

  let verified = false;
  for (const jwk of candidates) {
    const key = await importVerifyKey(jwk, alg);
    if (!key) continue;
    const algorithm = alg === 'ES256'
      ? { name: 'ECDSA', hash: 'SHA-256' }
      : { name: 'RSASSA-PKCS1-v1_5' };
    if (await crypto.subtle.verify(algorithm, key, signature, data)) {
      verified = true;
      break;
    }
  }
  if (!verified) throw new Error('Invalid JWT signature');

  const now = Math.floor(Date.now() / 1000);
  const tolerance = options.clockTolerance ?? 5;

  if (typeof payload.exp !== 'number' || payload.exp + tolerance < now) {
    throw new Error('JWT expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat - tolerance > now) {
    throw new Error('Invalid JWT iat');
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf - tolerance > now)) {
    throw new Error('JWT not yet valid');
  }
  if (typeof payload.sub !== 'string' || !payload.sub) {
    throw new Error('Missing JWT sub');
  }
  if (options.issuer && payload.iss !== options.issuer) {
    throw new Error('JWT issuer mismatch');
  }
  if (options.audience) {
    const aud = payload.aud;
    const matchesAud = Array.isArray(aud) ? aud.includes(options.audience) : aud === options.audience;
    if (!matchesAud) throw new Error('JWT audience mismatch');
    if ((Array.isArray(aud) && aud.length > 1) || payload.azp !== undefined) {
      if (payload.azp !== options.audience) throw new Error('JWT azp mismatch');
    }
  }
  if (options.nonce !== undefined && payload.nonce !== options.nonce) {
    throw new Error('JWT nonce mismatch');
  }

  return { header: { alg, kid: header.kid, typ: header.typ }, payload };
}
