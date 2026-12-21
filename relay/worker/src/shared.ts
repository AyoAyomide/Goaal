// Types, checks and replies shared by the Worker and its Durable Objects.
import type { CreateLimiter } from './limiter.ts';
import type { ShareRoom } from './room.ts';

export interface Env {
  ROOMS: DurableObjectNamespace<ShareRoom>;
  CREATE_LIMITS: DurableObjectNamespace<CreateLimiter>;
  GOALS: R2Bucket;
  // Missing in some local setups; then only the create limit applies.
  REQUEST_LIMITER?: RateLimit;
  MAX_BODY_MB?: string;
  MAX_MEMBERS?: string;
  ONLINE_SECONDS?: string;
  CREATE_LIMIT_PER_HOUR?: string;
  INACTIVE_DAYS?: string;
}

const number = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function limits(env: Env) {
  return {
    maxBodyBytes: number(env.MAX_BODY_MB, 30) * 1024 * 1024,
    maxMembers: number(env.MAX_MEMBERS, 100),
    onlineMs: number(env.ONLINE_SECONDS, 30) * 1000,
    createsPerHour: number(env.CREATE_LIMIT_PER_HOUR, 30),
    inactiveMs: number(env.INACTIVE_DAYS, 90) * 24 * 60 * 60 * 1000,
  };
}

export const ID = /^[A-Za-z0-9_-]{16,64}$/;
// A 32-byte value in base64url without padding: the room proof and its verifier.
export const PROOF = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export interface EncryptedPayload {
  iv: string;
  data: string;
}

export function validPayload(payload: unknown): payload is EncryptedPayload {
  if (typeof payload !== 'object' || payload === null) return false;
  const { iv, data } = payload as Record<string, unknown>;
  return typeof iv === 'string' && /^[A-Za-z0-9_-]{16}$/.test(iv) && typeof data === 'string' && BASE64URL.test(data);
}

// A member's display name, encrypted by the member with the share key. The relay stores it
// as an opaque blob and lists it only to the host. At most MAX_NAME_CHARS of ciphertext.
export const MAX_NAME_CHARS = 480;
export function validName(name: unknown): name is EncryptedPayload {
  return validPayload(name) && name.data.length <= MAX_NAME_CHARS;
}

// What a room answers to the Worker. `status` is the HTTP status to send.
export interface MemberInfo { memberId: string; joinedAt: number; online: boolean; name?: EncryptedPayload }
export type JsonValue = string | number | boolean | null | MemberInfo[];
export interface RoomResult {
  status: number;
  data?: { [key: string]: JsonValue };
  errors?: string;
}

// The same answer for a share that does not exist and for a wrong room proof, so a caller
// without the key cannot tell whether a room exists.
export const NOT_FOUND: RoomResult = { status: 404, errors: 'share not found' };

// The envelope every Goaal relay uses: { code, data, success }.
export function reply(status: number, data: { [key: string]: JsonValue } = {}, errors?: string): Response {
  const body = status === 200
    ? { code: status, data, success: true }
    : { code: status, data: { message: status === 429 ? 'too many requests' : 'unable to perform operation', errors, ...data }, success: false };
  return json(status, JSON.stringify(body));
}

export function json(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export const fromResult = (result: RoomResult): Response => reply(result.status, result.data, result.errors);

const toBase64Url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

export async function sha256(value: string | Uint8Array): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value);
}

// The room verifier: SHA-256 of the 32 proof bytes, in base64url. Clients send the
// verifier once, at create, and the proof on every later request.
export async function verifierOf(proof: string): Promise<string> {
  return toBase64Url(await sha256(fromBase64Url(proof)));
}

// Constant-time check of a presented proof against a stored verifier.
export async function proofMatches(proof: unknown, verifier: string | undefined): Promise<boolean> {
  const presented = typeof proof === 'string' && PROOF.test(proof) ? proof : 'A'.repeat(43);
  const given = new Uint8Array(await sha256(fromBase64Url(presented)));
  const expected = verifier && PROOF.test(verifier) ? fromBase64Url(verifier) : new Uint8Array(32);
  const same = given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
  return same && presented === proof && Boolean(verifier);
}

// Host tokens are stored only as SHA-256 hashes, compared in constant time.
export const hashToken = async (token: string): Promise<string> => toBase64Url(await sha256(token));

export async function tokenMatches(token: unknown, hash: string | undefined): Promise<boolean> {
  if (typeof token !== 'string' || !token || !hash) return false;
  const given = new Uint8Array(await sha256(token));
  const expected = fromBase64Url(hash);
  return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
}

export const newToken = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer);

// Close codes a room sends. Goaal reconnects after any other code.
export const CLOSE = {
  removed: 4003,
  stopped: 4004,
  left: 4005,
  replaced: 4006,
  unexpected: 1008,
} as const;
