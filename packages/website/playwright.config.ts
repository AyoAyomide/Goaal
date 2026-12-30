import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// Not the ports of the app's tests, so both can run at the same time.
const PORT = Number(process.env.PLAYWRIGHT_PORT || 4175) + 2000;
const url = `http://127.0.0.1:${PORT}`;

// Run `npm run build:website` first.
export default defineConfig({
  testDir: './tests',
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: url,
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
  },
  webServer: {
    // Cloudflare Pages on this computer, with the redirects and headers.
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    command: `npx wrangler pages dev --ip 127.0.0.1 --port ${PORT}`,
    url,
    reuseExistingServer: false,
  },
});
