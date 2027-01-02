// Takes the place of `cloudflare:test` when the same tests run on Node.js: see vitest.node.config.ts.
import worker from '../src/index.ts';
import type { AuthStore } from '../src/models/account/authStore.ts';
import { nodeEnv } from '../src/node/env.ts';
import { Storage } from '../src/node/storage.ts';
import { SETTINGS } from './settings.ts';

const storage = new Storage(':memory:');
const made = nodeEnv(SETTINGS, storage);

export const env = made.env;
export const createExecutionContext = () => ({ waitUntil: (work: Promise<unknown>) => void work.catch(() => {}), passThroughOnException() {} }) as unknown as ExecutionContext;
export const SELF = { fetch: (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), env, createExecutionContext()) };
export const runInDurableObject = async <T>(_store: AuthStore, look: (instance: AuthStore, state: { storage: Storage }) => T | Promise<T>): Promise<T> =>
  storage.exclusive(() => look(made.rawStore, { storage }));
export const runDurableObjectAlarm = (): Promise<boolean> => storage.runAlarm();
