// End-to-end encryption for shared goals. The key travels only inside the share code (or,
// for older shares, the share link after `#`), so the relay stores ciphertext it cannot read.
import { cleanName, memberProfile } from '../shared/member-profile.ts';
import type { MemberProfile } from '../shared/member-profile.ts';
export { cleanName, MAX_NAME_LENGTH } from '../shared/member-profile.ts';

const { subtle } = crypto;
const getRandomValues = <T extends Uint8Array<ArrayBuffer>>(bytes: T): T => crypto.getRandomValues(bytes);

const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'base64url'));

// The encrypted goal as the relay stores it.
export interface EncryptedPayload {
  iv: string;
  data: string;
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
