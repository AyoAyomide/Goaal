// Node.js bindings replacing Cloudflare's Durable Object and RateLimit bindings.
import { AuthStore } from '../models/account/authStore.ts';
import type { Env } from '../types/_interface.ts';
import type { Storage } from './storage.ts';

const MAX_TRACKED_KEYS = 50_000;

// Per-minute in-memory rate limiter with bounded LRU map size.
export function limiter(limit: number, maxTrackedKeys = MAX_TRACKED_KEYS): RateLimit {
  let counts = new Map<string, number>();
  let minute = 0;
  return {
    limit: async ({ key }: { key: string }) => {
      const now = Math.floor(Date.now() / 60_000);
      if (now !== minute) [minute, counts] = [now, new Map()];
      const current = counts.get(key);
      if (current !== undefined) {
        counts.delete(key);
      } else if (counts.size >= maxTrackedKeys) {
        const oldest = counts.keys().next().value;
        if (oldest !== undefined) counts.delete(oldest);
      }
      const count = (current ?? 0) + 1;
      counts.set(key, count);
      return { success: count <= limit };
    },
  } as RateLimit;
}

const numberOf = (name: string, text: string | undefined, fallback: number): number => {
  if (!text?.trim()) return fallback;
  const number = Number(text);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} must be a whole number above 0.`);
  return number;
};

// Serializes all AuthStore method calls through Storage's exclusive mutex, committing on success
// and rolling back uncommitted SQLite writes if a call throws synchronously or rejects.
function guardedStore(store: AuthStore, storage: Storage): AuthStore {
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        // Read-only JWKS lookup once the signing key is cached avoids deadlocking with SERVER_URL callbacks during account deletion.
        if (prop === 'publicJwks' && (target as unknown as { cachedKey?: unknown }).cachedKey) {
          return value.apply(target, args);
        }
        return storage.exclusive(() => value.apply(target, args));
      };
    },
  });
}

export function nodeEnv(settings: Record<string, string | undefined>, storage: Storage): { env: Env; store: AuthStore; rawStore: AuthStore } {
  const env = {
    ...settings,
    REQUEST_LIMITER: limiter(numberOf('MAX_REQUESTS_PER_MINUTE', settings.MAX_REQUESTS_PER_MINUTE, 120)),
    START_LIMITER: limiter(numberOf('MAX_STARTS_PER_MINUTE', settings.MAX_STARTS_PER_MINUTE, 20)),
  } as unknown as Env;
  const rawStore = new AuthStore({ storage } as unknown as DurableObjectState, env);
  const store = guardedStore(rawStore, storage);
  storage.startAlarms(() => rawStore.alarm());
  env.AUTH_STORE = { idFromName: () => 'global', get: () => store } as unknown as Env['AUTH_STORE'];
  return { env, store, rawStore };
}
