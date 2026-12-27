import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { imageMime, SHA256_PATTERN } from '../../shared/attachments.ts';

export default class AttachmentRead {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { repository }, params: { sha256 = '' }, request } = this.c;
    const bytes = SHA256_PATTERN.test(sha256) ? await repository.attachments.read(sha256).catch(() => null) : null;
    if (!bytes) return Echo.Error(404, 'Image not found.');
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
      headers: {
        'Content-Type': imageMime(bytes) || 'application/octet-stream',
        'Content-Length': String(bytes.length),
        // The name is the content hash, so a stored image never changes.
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  }
}
