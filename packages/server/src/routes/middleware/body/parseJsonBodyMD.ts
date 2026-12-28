import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import readBytes from './readBytes.ts';

// Reads the JSON body into c.body. JSON that is not an object leaves it empty, so that the checks
// after this one answer what is missing. `emptyIsFine` also allows no body at all.
export default (maxBytes: number, tooLarge = 'Request too large.', { emptyIsFine = false } = {}): Middleware<GoalEnv> => async c => {
  const bytes = await readBytes(c.request, maxBytes);
  if (!bytes) return Echo.Error(413, tooLarge);
  const text = new TextDecoder().decode(bytes);
  try {
    const value: unknown = JSON.parse(text === '' && emptyIsFine ? '{}' : text);
    if (value && typeof value === 'object' && !Array.isArray(value)) c.body = value as Record<string, unknown>;
  } catch { return Echo.Error(400, 'Invalid JSON.'); }
};
