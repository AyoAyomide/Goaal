// Hashing, random IDs, PKCE challenges and constant-time secret comparison.
// Secrets are stored only as SHA-256 hashes.

export const toBase64Url = (bytes: ArrayBuffer | Uint8Array): string => {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]!);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function sha256(value: string | Uint8Array): Promise<ArrayBuffer> {
  const data = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return crypto.subtle.digest('SHA-256', data as BufferSource);
}

export const hashToken = async (token: string): Promise<string> => toBase64Url(await sha256(token));

// A computer with a command, by the name that the person sees when they approve it. So what they let it do still counts
// after it connects again. Two computers with the same name are one here.
export const deviceOf = async (label = ''): Promise<string> => `c_${await hashToken(label)}`;

export async function tokenMatches(token: unknown, expectedHash: string | undefined): Promise<boolean> {
  if (typeof token !== 'string' || !token || !expectedHash) return false;
  const given = new Uint8Array(await sha256(token));
  const expected = fromBase64Url(expectedHash);
  return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
}

const hmacKey = (secret: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', fromBase64Url(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export const hmacOf = async (secret: string, text: string): Promise<string> =>
  toBase64Url(await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(text)));

export const hmacMatches = async (secret: string, text: string, code: string): Promise<boolean> =>
  crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64Url(code), new TextEncoder().encode(text));

export const randomBytes = (size = 32): Uint8Array<ArrayBuffer> => {
  const buf = new Uint8Array(new ArrayBuffer(size));
  crypto.getRandomValues(buf);
  return buf;
};

export const randomToken = (bytes = 32): string => toBase64Url(randomBytes(bytes));

export const randomId = (prefix: string, bytes = 16): string => `${prefix}${toBase64Url(randomBytes(bytes))}`;

// Human-friendly 8-character code for CLI browser approval (e.g. ABCD-2345).
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomUserCode(): string {
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

// PKCE S256 challenge = BASE64URL(SHA256(verifier)).
export const pkceChallenge = async (verifier: string): Promise<string> => toBase64Url(await sha256(verifier));
