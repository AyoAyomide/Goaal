// The goaal program that the browser tests run on: the source, or the file in GOAAL_TEST_PROGRAM.
// It serves the web app and saves the goals. See packages/server/tests/program.ts.
import type { TestContext } from 'node:test';
import { resolve } from 'node:path';
import { test } from '@playwright/test';
import { goaal } from '../../../server/tests/program.ts';
import type { Goaal } from '../../../server/tests/program.ts';
import { BASE_URL, TEST_DATA } from './test-data.ts';

// What the helper wants to do after a test, done by `end`.
export function computer(options: Parameters<typeof goaal>[1]): { one: Goaal; end(): Promise<void> } {
  const hooks: (() => unknown)[] = [];
  const one = goaal({ after: (hook: () => unknown) => { hooks.push(hook); } } as unknown as TestContext, options);
  return { one, end: async () => { for (const hook of hooks.splice(0)) await hook(); } };
}

// The goals that the web app shows, from outside the browser: as an agent or the terminal has them.
export function useGoals(): () => Goaal {
  let current: ReturnType<typeof computer> | undefined;
  test.beforeAll(() => { current = computer({ name: 'e2e', directory: resolve(TEST_DATA), app: BASE_URL }); });
  test.afterAll(() => current?.end());
  return () => current!.one;
}
