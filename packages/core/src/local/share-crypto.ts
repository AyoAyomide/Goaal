// End-to-end encryption for shared goals. The key travels only inside the share code (or,
// for older shares, the share link after `#`), so the relay stores ciphertext it cannot read.
import { cleanName, memberProfile } from '../shared/member-profile.ts';
import type { MemberProfile } from '../shared/member-profile.ts';
export { cleanName, MAX_NAME_LENGTH } from '../shared/member-profile.ts';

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
    throw new Error('Could not decrypt the shared goal. Check that the whole code was copied.');
  }
}

// A member's display name, so the host sees who joined. It is encrypted with the share key,
// like the goal, so the relay stores only ciphertext. The share ID and member ID are bound in
// as extra authenticated data, so the relay cannot move a name to another member. Names are
// padded to NAME_BYTES, so the ciphertext does not show how long the name is.
const NAME_BYTES = 256;
const nameData = (shareId: string, memberId: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`goaal-member-name-v1:${shareId}:${memberId}`);

export async function encryptName(key: string, shareId: string, memberId: string, name: string | MemberProfile): Promise<EncryptedPayload> {
  // Old hosts stop at the first zero byte. Store the profile in the existing
  // padding after it, keeping the name, encrypted size and relay API compatible.
  const profile = typeof name === 'string' ? null : memberProfile(name);
  const text = new TextEncoder().encode(profile
    ? profile.name + '\0' + (profile.kind === 'agent' ? '@' + profile.providerHandle : 'person')
    : cleanName(name));
  const padded = new Uint8Array(NAME_BYTES);
  padded.set(text);
  const iv = getRandomValues(new Uint8Array(12));
  const data = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: nameData(shareId, memberId) }, await importKey(key), padded);
  return { iv: toBase64Url(iv), data: toBase64Url(new Uint8Array(data)) };
}

// With older clients only the name is known. Do not guess the member type.
export async function decryptMember(key: string, shareId: string, memberId: string, payload: unknown): Promise<MemberProfile | { name: string | null }> {
  if (!isPayload(payload)) return { name: null };
  try {
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(payload.iv), additionalData: nameData(shareId, memberId) },
      await importKey(key), fromBase64Url(payload.data));
    const [label, type] = new TextDecoder('utf-8', { fatal: true }).decode(plain).split('\0', 2);
    const name = cleanName(label) || null;
    if (type === 'person') return memberProfile({ kind: 'person', name });
    if (type?.startsWith('@')) return memberProfile({ kind: 'agent', name, providerHandle: type });
    return { name };
  } catch {
    return { name: null };
  }
}

export async function decryptName(key: string, shareId: string, memberId: string, payload: unknown): Promise<string | null> {
  return (await decryptMember(key, shareId, memberId, payload)).name;
}

const isPayload = (value: unknown): value is EncryptedPayload => typeof value === 'object' && value !== null
  && typeof (value as EncryptedPayload).iv === 'string' && typeof (value as EncryptedPayload).data === 'string';

// Proof of key for the relay. The relay must not learn the key, and the share ID alone must
// not be enough to read a share, so every request carries a value derived from the key:
//   proof    = HKDF-SHA256(key, salt = share ID, info = "goaal-room-auth-v1"), 32 bytes, base64url
//   verifier = SHA-256(proof bytes), base64url
// The host sends the verifier once, when it creates the share; later requests send the proof
// (`Authorization: Goaal <proof>`) and the relay compares SHA-256(proof) with the verifier.
// The proof cannot be turned back into the key, so it cannot decrypt the goal.
const ROOM_AUTH_INFO = 'goaal-room-auth-v1';

export async function deriveRoomAuth(key: string, shareId: string): Promise<string> {
  const material = await subtle.importKey('raw', fromBase64Url(key), 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(shareId), info: new TextEncoder().encode(ROOM_AUTH_INFO) }, material, 256);
  return toBase64Url(new Uint8Array(bits));
}

export async function roomVerifier(auth: string): Promise<string> {
  return toBase64Url(new Uint8Array(await subtle.digest('SHA-256', fromBase64Url(auth))));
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

// Share codes: one string that holds everything needed to join, such as
// GOAAL-04F1…. They replace share links; parseLink stays so old links keep working.
//
// Bytes, before encoding:
//   [0]       version (CODE_VERSION)
//   [1]       share ID length (n)
//   [2]       relay length (r); 0 means the default relay
//   [3..]     share ID (n ASCII bytes), key (32 bytes), relay (r UTF-8 bytes)
//   [last 4]  CRC-32 of all bytes before it, big-endian, to catch typos
// The bytes are written in Crockford base32 (0-9, A-Z without I, L, O, U), with no dashes,
// so a double-click selects the whole part after GOAAL-. Reading ignores case, spaces,
// line breaks and dashes, and treats O as 0 and I or L as 1.
export const CODE_PREFIX = 'GOAAL-';
const CODE_VERSION = 1;
const KEY_BYTES = 32;
const CHECK_BYTES = 4;
const HEADER_BYTES = 3;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_TEXT = {
  notCode: 'That is not a Goaal share code. Codes start with GOAAL-.',
  incomplete: 'This code is incomplete. Copy the whole code and try again.',
  typo: 'This code has a typo. Check it and try again.',
  newer: 'This code needs a newer version of Goaal. Update Goaal and try again.',
  invalid: 'This share code is not valid. Ask for a new one.',
  noRelay: 'This code uses the default relay, but none is set. Ask for a code that includes the relay.',
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function withCheck(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + CHECK_BYTES);
  out.set(body);
  new DataView(out.buffer).setUint32(body.length, crc32(body));
  return out;
}

const checkOk = (bytes: Uint8Array): boolean => bytes.length > CHECK_BYTES
  && new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(bytes.length - CHECK_BYTES) === crc32(bytes.subarray(0, bytes.length - CHECK_BYTES));

function toBase32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

// Returns null when a character is not base32.
function fromBase32(text: string): Uint8Array | null {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(bytes);
}

const base32Length = (bytes: number): number => Math.ceil(bytes * 8 / 5);

// Makes a share code. The relay is left out when it is the default relay, which keeps the
// code shorter; with no default relay (defaultRelay ''), the relay is always included.
export function makeCode(share: ShareLink, defaultRelay = ''): string {
  if (!SHARE_ID.test(share.shareId) || !KEY.test(share.key)) throw new Error('Cannot make a share code from this share.');
  const relay = defaultRelay && share.relay === defaultRelay ? new Uint8Array(0) : new TextEncoder().encode(share.relay);
  if (relay.length > 255) throw new Error('The relay address is too long for a share code.');
  const id = new TextEncoder().encode(share.shareId);
  const body = new Uint8Array(HEADER_BYTES + id.length + KEY_BYTES + relay.length);
  body.set([CODE_VERSION, id.length, relay.length]);
  body.set(id, HEADER_BYTES);
  body.set(fromBase64Url(share.key), HEADER_BYTES + id.length);
  body.set(relay, HEADER_BYTES + id.length + KEY_BYTES);
  return CODE_PREFIX + toBase32(withCheck(body));
}

// Reads a share code. Throws an Error with a message ready to show when the code is not
// a code, is cut short, has a typo, or comes from a newer Goaal.
export function parseCode(code: unknown, defaultRelay = ''): ShareLink {
  const compact = String(code ?? '').replace(/\s+/g, '').toUpperCase();
  if (!compact.startsWith(CODE_PREFIX)) throw new Error(CODE_TEXT.notCode);
  const text = compact.slice(CODE_PREFIX.length).replace(/-/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const bytes = fromBase32(text);
  if (!bytes) throw new Error(CODE_TEXT.typo);
  if (bytes.length < HEADER_BYTES) throw new Error(CODE_TEXT.incomplete);
  if (bytes[0] !== CODE_VERSION) throw new Error(checkOk(bytes) ? CODE_TEXT.newer : CODE_TEXT.typo);
  const [, idLength, relayLength] = bytes;
  const total = HEADER_BYTES + idLength + KEY_BYTES + relayLength + CHECK_BYTES;
  if (text.length < base32Length(total)) throw new Error(CODE_TEXT.incomplete);
  // The unused bits at the end must be 0, so a typo in the last character is caught too.
  if (text.length > base32Length(total) || toBase32(bytes) !== text || !checkOk(bytes)) throw new Error(CODE_TEXT.typo);
  const shareId = new TextDecoder().decode(bytes.subarray(HEADER_BYTES, HEADER_BYTES + idLength));
  const keyStart = HEADER_BYTES + idLength;
  const key = toBase64Url(bytes.subarray(keyStart, keyStart + KEY_BYTES));
  if (!SHARE_ID.test(shareId)) throw new Error(CODE_TEXT.invalid);
  if (!relayLength && !defaultRelay) throw new Error(CODE_TEXT.noRelay);
  let relay: string;
  try { relay = relayLength ? new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(keyStart + KEY_BYTES, keyStart + KEY_BYTES + relayLength)) : defaultRelay; }
  catch { throw new Error(CODE_TEXT.invalid); }
  return { relay: relayUrl(relay), shareId, key };
}

// Joining accepts a share code, an invite link (https://goaal.app/#join=GOAAL-…), or a share link
// from older versions of Goaal.
export function parseInvite(text: unknown, defaultRelay = ''): ShareLink {
  const value = String(text ?? '').trim();
  const invite = value.indexOf('#join=');
  if (invite >= 0) return parseCode(value.slice(invite + '#join='.length), defaultRelay);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return parseLink(value);
  return parseCode(value, defaultRelay);
}
