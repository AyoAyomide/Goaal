#!/usr/bin/env node
// Runs this relay on your own computer or server, without a Cloudflare account:
//
//   npm start -- [--host 127.0.0.1] [--port 8787] [--data ./data]
//
// It is the same code as https://relay.goaal.app, in Cloudflare's own runtime (workerd, through
// wrangler). The limit on requests per address is off: behind a reverse proxy, all requests have one
// address. Set such a limit in the proxy. The other limits are the vars in wrangler.jsonc, and an
// environment variable of the same name changes one, such as CREATE_LIMIT_PER_HOUR=100.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dirname, '..');
const WRANGLER = join(ROOT, 'node_modules/wrangler/bin/wrangler.js');

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: '8787' },
  data: { type: 'string', default: join(ROOT, 'data') },
} });
if (!existsSync(WRANGLER)) {
  console.error('Run npm ci in packages/relay first.');
  process.exit(1);
}
const data = resolve(values.data);
mkdirSync(data, { recursive: true, mode: 0o700 });

const config = JSON.parse(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
delete config.$schema;
delete config.ratelimits;
delete config.services;
config.main = join(ROOT, config.main);
config.vars.SERVER_ONLY = '0';
for (const name of Object.keys(config.vars)) config.vars[name] = process.env[name] ?? config.vars[name];
for (const name of ['ADDRESS_HEADER', 'SERVER_SECRET']) {
  if (process.env[name]) config.vars[name] = process.env[name];
}
const file = join(data, 'wrangler.json');
writeFileSync(file, JSON.stringify(config, null, 2));

const child = spawn(process.execPath, [WRANGLER, 'dev', '--config', file, '--ip', values.host, '--port', values.port, '--persist-to', data, '--inspector-port', '0', '--log-level', 'warn', '--show-interactive-dev-session=false'], {
  cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 0));

const url = `http://${values.host === '0.0.0.0' ? '127.0.0.1' : values.host}:${values.port}`;
for (;;) {
  const isUp = await fetch(`${url}/v2/status`).then(answer => answer.ok, () => false);
  if (isUp) break;
  await new Promise(done => setTimeout(done, 200));
}
console.log(`The Goaal relay runs at ${url}. Its encrypted data is in ${data}.`);
console.log(`To use it on this computer: goaal share relay ${url}`);
