import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

const TOO_LARGE = 'request body is too large';

async function readJson(c: RouteContext, required: boolean): Promise<Response | void> {
  const { request } = c;
  const contentType = request.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';', 1)[0]!.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    if (!required) {
      c.body = {};
      return;
    }
    return Echo.Error(415, 'JSON required');
  }

  const maxBytes = c.locals.config.maxBodyBytes;
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) {
    return Echo.Error(413, TOO_LARGE);
  }

  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel();
      return Echo.Error(413, TOO_LARGE);
    }
    chunks.push(value);
  }

  if (length === 0 && !required) {
    c.body = {};
    return;
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      c.body = value as Record<string, unknown>;
      return;
    }
  } catch { /* Answered below. */ }

  return Echo.Error(400, 'invalid request body');
}

export default (c: RouteContext) => readJson(c, true);
export const parseOptionalJsonBodyMD = (c: RouteContext) => readJson(c, false);
