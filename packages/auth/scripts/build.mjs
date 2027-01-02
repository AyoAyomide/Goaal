#!/usr/bin/env node
// Makes dist/server.js: the sign-in service for Node.js, in one file without libraries. It is the same code as on Cloudflare.
// Only what Cloudflare itself gives comes from src/node.
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '..');
await build({
  entryPoints: [join(ROOT, 'src/node/start.ts')],
  outfile: join(ROOT, 'dist/server.js'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22.13', logLevel: 'warning',
  alias: { 'cloudflare:workers': join(ROOT, 'src/node/cloudflare-workers.ts'), 'cloudflare:sockets': join(ROOT, 'src/node/cloudflare-sockets.ts') },
});
