import { rm } from 'node:fs/promises';
import { TEST_DATA } from './test-data.ts';

// Start every run with an empty data folder. The server makes the folders it needs.
export default async function globalSetup(): Promise<void> {
  await rm(TEST_DATA, { recursive: true, force: true });
}
