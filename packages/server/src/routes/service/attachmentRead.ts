import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { isMissing } from '../../models/stored-images.ts';
import { safeMediaMime, SHA256_PATTERN } from '../../shared/attachments.ts';

function parseRange(header: string | undefined, total: number): [number, number] | 'invalid' | null {
  if (!header || !total) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return 'invalid';
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!suffix) return 'invalid';
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total) return 'invalid';
  return [start, end];
}

export default class AttachmentRead {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { repository }, req } = this.c;
    const sha256 = req.param('sha256') ?? '';
    if (!SHA256_PATTERN.test(sha256)) return Echo.Error(404, 'File not found.');

    const responseHeaders = (sample: Uint8Array): Record<string, string> => {
      const mediaMime = safeMediaMime(sample);
      return {
        'Content-Type': mediaMime || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        // The name is the content hash, so a stored file never changes.
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        ...(mediaMime ? {} : { 'Content-Disposition': 'attachment' }),
      };
    };

    if (req.method === 'HEAD' && repository.attachments.head) {
      const info = await repository.attachments.head(sha256).catch(error => { if (isMissing(error)) return null; throw error; });
      if (!info) return Echo.Error(404, 'File not found.');
      const headers = responseHeaders(info.prefix);
      const range = parseRange(req.header('range'), info.size);
      if (range === 'invalid') {
        return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${info.size}` } });
      }
      if (range) {
        const [start, end] = range;
        return new Response(null, {
          status: 206,
          headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${info.size}` },
        });
      }
      return new Response(null, { headers: { ...headers, 'Content-Length': String(info.size) } });
    }

    const bytes = await repository.attachments.read(sha256).catch(error => { if (isMissing(error)) return null; throw error; });
    if (!bytes) return Echo.Error(404, 'File not found.');
    const headers = responseHeaders(bytes);
    const range = parseRange(req.header('range'), bytes.length);
    if (range === 'invalid') {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${bytes.length}` } });
    }
    if (range) {
      const [start, end] = range;
      const slice = bytes.subarray(start, end + 1);
      return new Response(req.method === 'HEAD' ? null : new Uint8Array(slice), {
        status: 206,
        headers: { ...headers, 'Content-Length': String(slice.length), 'Content-Range': `bytes ${start}-${end}/${bytes.length}` },
      });
    }
    return new Response(req.method === 'HEAD' ? null : new Uint8Array(bytes), {
      headers: { ...headers, 'Content-Length': String(bytes.length) },
    });
  }
}
