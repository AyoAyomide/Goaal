import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { BASE_URL, SITE_PORT, SITE_URL, TEST_DATA } from './tests/e2e/test-data.ts';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  // Starts and stops the goaal program that serves the app.
  globalSetup: './tests/e2e/global-setup.ts',
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: BASE_URL,
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  webServer: {
    // The scripts belong to the repo root.
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    // Like the data of the program: nothing stays from an earlier run. Runs on other ports can go on at the same time.
    command: `node -e "require('node:fs').rmSync(process.env.GOAAL_DATA_DIR, { recursive: true, force: true })" && npm run preview -- --port ${SITE_PORT} --strictPort --bypass-lock`,
    url: SITE_URL,
    reuseExistingServer: false,
    env: { GOAAL_DATA_DIR: `${TEST_DATA}-site` },
  },
});
