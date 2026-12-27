import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { computer } from './program.ts';
import { PORT, TEST_DATA } from './test-data.ts';

// Starts goaal with an empty data folder, for the whole run. What it returns stops it.
export default async function globalSetup(): Promise<() => Promise<void>> {
  await rm(TEST_DATA, { recursive: true, force: true });
  const { one, end } = computer({ name: 'e2e-app', directory: resolve(TEST_DATA), env: { GOAAL_APP_PORT: String(PORT) } });
  try { await one.url(); }
  catch (error) { await end(); throw error; }
  return end;
}
