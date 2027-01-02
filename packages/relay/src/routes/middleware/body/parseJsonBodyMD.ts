import type { Middleware, RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

const TOO_LARGE = 'the shared goal is too large for this relay';
export const METADATA_MAX_BYTES = 16 * 1024;

// Reads the JSON body into c.body, refusing it as soon as it passes the size limit.
export default (limit?: number): Middleware => async (c: RouteContext) => {
  const { request } = c;
  const maxBytes = limit === undefined ? c.locals.config.maxBodyBytes : Math.min(limit, c.locals.config.maxBodyBytes);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return Echo.Error(415, 'JSON required');
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return Echo.Error(413, TOO_LARGE);
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) { await reader.cancel(); return Echo.Error(413, TOO_LARGE); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) { c.body = value as Record<string, unknown>; return; }
  } catch { /* Answered below. */ }
  return Echo.Error(400, 'invalid request body');
};
