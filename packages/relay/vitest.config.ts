import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // Smaller limits so the tests can reach them quickly.
      miniflare: { bindings: { SERVER_ONLY: '0', MAX_MEMBERS: '3', MAX_BODY_MB: '1', CREATE_LIMIT_PER_HOUR: '5' } },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
});
