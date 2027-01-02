import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The same tests as vitest.config.ts, on Node.js, and those of src/node.
const here = (path: string): string => resolve(import.meta.dirname, path);
export default defineConfig({
  resolve: { alias: {
    'cloudflare:test': here('test/node-runtime.ts'),
    'cloudflare:workers': here('src/node/cloudflare-workers.ts'),
    'cloudflare:sockets': here('src/node/cloudflare-sockets.ts'),
  } },
  test: { include: ['test/*.test.ts', 'test/node/*.test.ts'], testTimeout: 30_000 },
});
