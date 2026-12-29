// Helper to obtain the singleton AuthStore Durable Object stub.
import type { Env } from '../../types/_interface.ts';

export const authStoreOf = (env: Env) => env.AUTH_STORE.get(env.AUTH_STORE.idFromName('global'));
