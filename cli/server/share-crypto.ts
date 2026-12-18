// End-to-end encryption for shared goals. The key travels only inside the share link
// (after `#`), so the relay stores ciphertext it cannot read.
const { subtle } = globalThis.crypto;
const getRandomValues = <T extends Uint8Array<ArrayBuffer>>(bytes: T): T => globalThis.crypto.getRandomValues(bytes);
const SHARE_ID = /^[A-Za-z0-9_-]{16,64}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'base64url'));

// The encrypted goal as the relay stores it.
export interface EncryptedPayload {
  iv: string;
  data: string;
}

export interface ShareLink {
  relay: string;
  shareId: string;
  key: string;
}

export function generateKey(): string {
  return toBase64Url(getRandomValues(new Uint8Array(32)));
}

export function generateMemberId(): string {
  return toBase64Url(getRandomValues(new Uint8Array(18)));
}

const importKey = (key: string): Promise<CryptoKey> => subtle.importKey('raw', fromBase64Url(key), 'AES-GCM', false, ['encrypt', 'decrypt']);

// The share ID is bound in as extra authenticated data, so a payload cannot be moved
// to another share.
export async function encryptGoal(key: string, shareId: string, value: unknown): Promise<EncryptedPayload> {
  const iv = getRandomValues(new Uint8Array(12));
  const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(shareId) },
    await importKey(key), new TextEncoder().encode(JSON.stringify(value)));
  return { iv: toBase64Url(iv), data: toBase64Url(new Uint8Array(data)) };
}

export async function decryptGoal(key: string, shareId: string, payload: EncryptedPayload): Promise<unknown> {
  try {
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(payload.iv), additionalData: new TextEncoder().encode(shareId) },
      await importKey(key), fromBase64Url(payload.data));
    return JSON.parse(new TextDecoder().decode(plain)) as unknown;
  } catch {
    throw new Error('Could not decrypt the shared goal. Check that the full link was copied.');
  }
}

// Relays must use HTTPS unless they run on this computer.
export function relayUrl(value: unknown): string {
  let url: URL;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('Enter a relay address such as https://relay.example.com.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('The relay must use https:// (http:// is allowed only for localhost).');
  if (url.username || url.password || url.search || url.hash) throw new Error('The relay address must not include a login, query, or #.');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function makeLink(relay: string, shareId: string, key: string): string {
  return `${relay}/v2/s/${shareId}#k=${key}`;
}

export function parseLink(link: unknown): ShareLink {
  let url: URL;
  try { url = new URL(String(link || '').trim()); }
  catch { throw new Error('That is not a Goaal share link.'); }
  const match = /^(.*)\/v2\/s\/([^/]+)$/.exec(url.pathname);
  const key = new URLSearchParams(url.hash.slice(1)).get('k');
  if (!match || !SHARE_ID.test(match[2]) || key === null || !KEY.test(key)) throw new Error('That is not a complete Goaal share link. Copy the whole link, including the part after #.');
  return { relay: relayUrl(url.origin + match[1]), shareId: match[2], key };
}
