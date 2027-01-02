#!/usr/bin/env node
// Runs the server on this computer as it runs on Cloudflare, without a Cloudflare account:
//
//   npm run cloudflare -w @goaal/server -- [--host 127.0.0.1] [--port 8790] [--data ./data/cloudflare]
//   npm run cloudflare -w @goaal/server -- --token sam       prints a sign-in for the test user "sam"
//
// It is the same code as on Cloudflare, in Cloudflare's own runtime (workerd, through wrangler). The
// server has no way around the sign-in: this script makes its own signing key, kept in the data
// folder, and tells the server to trust it. To use a real sign-in service instead, set GOAAL_AUTH_ISSUER,
// GOAAL_AUTH_AUDIENCE and GOAAL_AUTH_KEYS_URL. Any other var in wrangler.jsonc can be changed the same way.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';
import type { JWK } from 'jose';

const ROOT = resolve(import.meta.dirname, '..');
const LOCAL = { GOAAL_AUTH_ISSUER: 'goaal-on-this-computer', GOAAL_AUTH_AUDIENCE: 'goaal-on-this-computer' };

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: '8790' },
  data: { type: 'string', default: join(ROOT, 'data/cloudflare') },
  token: { type: 'string' },
} });
const data = resolve(values.data);
mkdirSync(data, { recursive: true, mode: 0o700 });

async function localKey(): Promise<{ privateKey: JWK; publicKey: JWK }> {
  const file = join(data, 'sign-in-key.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const pair = await generateKeyPair('ES256', { extractable: true });
  const describe = async (key: CryptoKey): Promise<JWK> => ({ ...await exportJWK(key), alg: 'ES256', kid: 'local' });
  const saved = { privateKey: await describe(pair.privateKey), publicKey: await describe(pair.publicKey) };
  writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
  return saved;
}

if (values.token !== undefined) {
  const { privateKey } = await localKey();
  console.log(await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'local' }).setSubject(values.token)
    .setIssuer(LOCAL.GOAAL_AUTH_ISSUER).setAudience(LOCAL.GOAAL_AUTH_AUDIENCE).setIssuedAt().setExpirationTime('1d').sign(await importJWK(privateKey, 'ES256')));
  process.exit(0);
}

const config = JSON.parse(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
delete config.$schema;
// Set GOAAL_RELAY_URL to share goals.
delete config.services;
// Behind a reverse proxy everyone has the same address: set such a limit in the proxy.
config.ratelimits = config.ratelimits.filter((limit: { name: string }) => !['REQUEST_LIMITER', 'APP_LIMITER'].includes(limit.name));
config.main = join(ROOT, config.main);
// Not goaal.app's own values.
for (const name of ['GOAAL_AUTH_NAME', 'GOAAL_AUTH_URL', 'GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS', 'GOAAL_ALLOWED_ORIGINS', 'GOAAL_MCP_URL', 'GOAAL_RELAY_URL']) config.vars[name] = '';
for (const name of Object.keys(config.vars)) config.vars[name] = process.env[name] ?? config.vars[name];
const isLocalSignIn = !config.vars.GOAAL_AUTH_ISSUER;
if (isLocalSignIn) Object.assign(config.vars, LOCAL, { GOAAL_AUTH_KEYS_URL: '', GOAAL_AUTH_KEYS: JSON.stringify({ keys: [(await localKey()).publicKey] }) });
const file = join(data, 'wrangler.json');
writeFileSync(file, JSON.stringify(config, null, 2));

const load = createRequire(import.meta.url);
const wrangler = join(dirname(load.resolve('wrangler/package.json')), 'bin/wrangler.js');
const child = spawn(process.execPath, [wrangler, 'dev', '--config', file, '--ip', values.host, '--port', values.port, '--persist-to', data, '--inspector-port', '0', '--log-level', 'warn', '--show-interactive-dev-session=false'], {
  cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 0));

const url = `http://${values.host === '0.0.0.0' ? '127.0.0.1' : values.host}:${values.port}`;
while (!await fetch(`${url}/api/info`).then(answer => answer.ok, () => false)) await new Promise(done => setTimeout(done, 200));
console.log(`The Goaal server runs at ${url}. Its data is in ${data}.`);
if (isLocalSignIn) console.log('It accepts test users only. For a sign-in, add: -- --token <name>');
