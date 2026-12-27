// Encrypted goals in R2, one object per saved version: shares/<shareId>/<version>-<uuid>.json
import type { EncryptedPayload, Env } from '../../types/_interface.ts';
import { pickPayload } from '../../helpers/@rules.ts';

export const payloadPrefix = (shareId: string): string => `shares/${shareId}/`;

export const newPayloadRef = (shareId: string, version: number): string => `${payloadPrefix(shareId)}${version}-${crypto.randomUUID()}.json`;

export async function putPayload(env: Env, ref: string, payload: EncryptedPayload): Promise<void> {
  await env.GOALS.put(ref, JSON.stringify(pickPayload(payload)), { httpMetadata: { contentType: 'application/json' } });
}

// The stored JSON text, or null when the object is gone.
export async function readPayload(env: Env, ref: string): Promise<string | null> {
  const object = await env.GOALS.get(ref);
  return object ? object.text() : null;
}

export const deletePayload = (env: Env, ref: string): Promise<void> => env.GOALS.delete(ref);

export async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    if (page.objects.length) await bucket.delete(page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
