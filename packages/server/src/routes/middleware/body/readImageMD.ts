import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { DEFAULT_MAX_FILE_BYTES, formatBytes } from '../../../shared/attachments.ts';
import readBytes from './readBytes.ts';

const check: Middleware<GoalEnv> = async (c, next) => {
  const maxBytes = c.env.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const bytes = await readBytes(c.req.raw, maxBytes);
  if (!bytes) return Echo.Error(413, `File is too large (${formatBytes(maxBytes)} maximum).`);
  c.set('bytes', bytes);
  await next();
};

export default check;
