// The relay's settings, read from the vars in wrangler.jsonc. A missing or bad value uses
// the default.
import type { Env } from '../types/_interface.ts';

const number = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function serviceConfig(env: Env) {
  return {
    maxBodyBytes: number(env.MAX_BODY_MB, 30) * 1024 * 1024,
    maxMembers: number(env.MAX_MEMBERS, 100),
    onlineMs: number(env.ONLINE_SECONDS, 30) * 1000,
    // A server says again and again that someone looks. Longer than its GOAAL_NEWS_CHECK_SECONDS.
    lookingMs: number(env.LOOKING_MINUTES, 12) * 60 * 1000,
    createsPerHour: number(env.CREATE_LIMIT_PER_HOUR, 30),
    inactiveMs: number(env.INACTIVE_DAYS, 90) * 24 * 60 * 60 * 1000,
  };
}

export type ServiceConfigShape = ReturnType<typeof serviceConfig>;
