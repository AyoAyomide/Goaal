import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { TEST_DATA } from './tests/e2e/test-data.ts';

const port = Number(process.env.PLAYWRIGHT_PORT || 4175);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  globalSetup: './tests/e2e/global-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL,
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  webServer: {
    // The scripts and the test data folder belong to the repo root.
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    command: `npm run preview -- --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    env: { GOAAL_DATA_DIR: TEST_DATA },
  },
});
