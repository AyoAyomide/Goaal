// The settings of the hosted Goaal: the vars and bindings of wrangler.jsonc.
import type { UserGoals } from './user-goals.ts';

export interface HostedEnv {
  USERS: DurableObjectNamespace<UserGoals>;
  // Missing in some local setups; then nothing limits the requests.
  REQUEST_LIMITER?: RateLimit;
  USER_LIMITER?: RateLimit;
  // Who signs the sign-in tokens, and for which app. All requests are refused without these.
  AUTH_ISSUER?: string;
  AUTH_AUDIENCE?: string;
  // The public keys that prove a token: an address, or the keys themselves as JSON.
  AUTH_KEYS_URL?: string;
  AUTH_KEYS?: string;
  // The web apps that may call this server, separated by commas.
  ALLOWED_ORIGINS?: string;
  MAX_GOALS?: string;
  MAX_TASKS?: string;
  MAX_BODY_MB?: string;
}

const MB = 1024 * 1024;
// Cloudflare stores at most 2 MB in one value. A goal's history keeps each version as one value, and
// compressing hardly helps for some text.
export const MAX_HOSTED_GOAL_BYTES = 1.5 * MB;

export interface GoalLimits { goals: number; tasks: number }

const positive = (value: string | undefined, fallback: number): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

export const goalLimits = (env: HostedEnv): GoalLimits => ({ goals: positive(env.MAX_GOALS, 100), tasks: positive(env.MAX_TASKS, 5000) });
export const maxBodyBytes = (env: HostedEnv): number => positive(env.MAX_BODY_MB, 8) * MB;
export const allowedOrigins = (env: HostedEnv): string[] => (env.ALLOWED_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean);
