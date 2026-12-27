// Proofs, verifiers and host tokens. Secrets are stored only as SHA-256 hashes and
// compared in constant time.
import { PROOF } from '../constants/index.ts';

const toBase64Url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

export async function sha256(value: string | Uint8Array): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value);
}

export async function hashText(text: string): Promise<string> {
  return [...new Uint8Array(await sha256(text))].map(byte => byte.toString(16).padStart(2, '0')).join('');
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

export const hashToken = async (token: string): Promise<string> => toBase64Url(await sha256(token));

export async function tokenMatches(token: unknown, hash: string | undefined): Promise<boolean> {
  if (typeof token !== 'string' || !token || !hash) return false;
  const given = new Uint8Array(await sha256(token));
  const expected = fromBase64Url(hash);
  return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
}

export const newToken = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer);
