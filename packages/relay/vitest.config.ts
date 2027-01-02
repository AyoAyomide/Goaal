import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // Smaller limits so the tests can reach them quickly.
      miniflare: {
        // Keeps what the relay tells the Goaal server. Read it with a GET. It can't be reached about shard_999.
        workers: [{ name: 'goaal-server', modules: true, compatibilityDate: '2026-12-01', script: `let said = [];
          export default { async fetch(request) { if (request.method === 'GET') return Response.json(said); const text = await request.text(); if (text.includes('shard_999.')) return new Response('', { status: 503 }); said.push(JSON.parse(text)); return new Response('{}'); } };` }],
        bindings: { SERVER_ONLY: '0', MAX_MEMBERS: '3', MAX_BODY_MB: '1', CREATE_LIMIT_PER_HOUR: '5' },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
});
