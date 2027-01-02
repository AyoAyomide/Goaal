import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { SETTINGS } from './test/settings.ts';

// On Cloudflare's own runtime. vitest.node.config.ts runs the same tests on Node.js.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: SETTINGS,
      },
    }),
  ],
  test: { include: ['test/*.test.ts'], testTimeout: 30_000 },
});
