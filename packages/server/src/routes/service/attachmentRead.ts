import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { isMissing } from '../../models/stored-images.ts';
import { imageMime, SHA256_PATTERN } from '../../shared/attachments.ts';

export default class AttachmentRead {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { repository }, req } = this.c;
    const sha256 = req.param('sha256') ?? '';
    const bytes = SHA256_PATTERN.test(sha256) ? await repository.attachments.read(sha256).catch(error => { if (isMissing(error)) return null; throw error; }) : null;
    if (!bytes) return Echo.Error(404, 'Image not found.');
    return new Response(req.method === 'HEAD' ? null : new Uint8Array(bytes), {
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
