import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { imageMime, MAX_IMAGE_BYTES } from '../../../shared/attachments.ts';
import readBytes from './readBytes.ts';

export default async (c: RouteContext) => {
  const bytes = await readBytes(c.request, MAX_IMAGE_BYTES);
  if (!bytes) return Echo.Error(413, 'Image is too large (1 MB maximum).');
  if (!imageMime(bytes)) return Echo.Error(400, 'Unsupported image. Use PNG, JPEG, GIF, or WebP.');
  c.locals.bytes = bytes;
};
