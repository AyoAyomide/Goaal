// Small checks used by the body middleware and the rooms.
import type { EncryptedPayload } from '../types/_interface.ts';
import { BASE64URL, ID, MAX_NAME_CHARS } from '../constants/index.ts';

export const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

export const isVersion = (value: unknown, min: number): value is number => Number.isSafeInteger(value) && (value as number) >= min;

export function isPayload(payload: unknown): payload is EncryptedPayload {
  if (typeof payload !== 'object' || payload === null) return false;
  const { iv, data } = payload as Record<string, unknown>;
  return typeof iv === 'string' && /^[A-Za-z0-9_-]{16}$/.test(iv) && typeof data === 'string' && BASE64URL.test(data);
}

// A member's display name, encrypted by the member with the share key. The relay stores it
// as an opaque blob and lists it only to the host.
export const isName = (name: unknown): name is EncryptedPayload => isPayload(name) && name.data.length <= MAX_NAME_CHARS;

// Only the two fields are kept, so nothing else is stored.
export const pickPayload = (payload: EncryptedPayload): EncryptedPayload => ({ iv: payload.iv, data: payload.data });
