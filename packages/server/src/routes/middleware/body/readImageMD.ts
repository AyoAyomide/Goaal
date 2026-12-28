import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { imageMime, MAX_IMAGE_BYTES } from '../../../shared/attachments.ts';
import readBytes from './readBytes.ts';

const check: Middleware<GoalEnv> = async (c, next) => {
  const bytes = await readBytes(c.req.raw, MAX_IMAGE_BYTES);
  if (!bytes) return Echo.Error(413, 'Image is too large (1 MB maximum).');
  if (!imageMime(bytes)) return Echo.Error(400, 'Unsupported image. Use PNG, JPEG, GIF, or WebP.');
  c.set('bytes', bytes);
  await next();
};

export default check;
