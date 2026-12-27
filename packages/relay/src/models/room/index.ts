// The Durable Objects: one ShareRoom per share, one CreateLimiter per hashed address.
import type { Env } from '../../types/_interface.ts';

export const roomOf = (env: Env, shareId: string) => env.ROOMS.get(env.ROOMS.idFromName(shareId));

export const createLimiterOf = (env: Env, key: string) => env.CREATE_LIMITS.get(env.CREATE_LIMITS.idFromName(key));
