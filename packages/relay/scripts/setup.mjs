#!/usr/bin/env node
// Puts this relay on your own Cloudflare account: npm run setup
//
// Signs in with your browser when needed, makes the bucket for the encrypted goals, and deploys. Run it again to update.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WRANGLER = join(ROOT, 'node_modules/wrangler/bin/wrangler.js');
const BUCKET = 'goaal-shared-goals';

if (!existsSync(WRANGLER)) {
  console.error('Run npm ci in packages/relay first.');
  process.exit(1);
}

const folder = mkdtempSync(join(tmpdir(), 'goaal-relay-setup-'));
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
const report = join(folder, 'report.ndjson');

// Runs wrangler. With `quiet`, returns what it said instead of showing it.
const wrangler = (args, { quiet = false } = {}) => new Promise(done => {
  const child = spawn(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', WRANGLER_OUTPUT_FILE_PATH: report },
  });
  let said = '';
  if (quiet) for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { said += text; });
  child.on('exit', code => done({ ok: code === 0, said }));
});
const stop = message => { console.error(message); process.exit(1); };

const who = await wrangler(['whoami', '--json'], { quiet: true });
if (!who.ok && !(await wrangler(['login'])).ok) stop('Could not sign in to Cloudflare.');

const bucket = await wrangler(['r2', 'bucket', 'info', BUCKET], { quiet: true });
if (!bucket.ok && !(await wrangler(['r2', 'bucket', 'create', BUCKET])).ok) {
  stop(`Could not make the bucket ${BUCKET}. Turn on R2 in the Cloudflare dashboard first, then run this again.`);
}

if (!(await wrangler(['deploy', '--var', 'SERVER_ONLY:0'])).ok) stop('Could not deploy the relay.');
const targets = readFileSync(report, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).findLast(entry => entry.type === 'deploy')?.targets ?? [];
const address = targets.map(target => target.trim().split(/\s/)[0]).find(target => /^(https:\/\/)?[\w.-]+\.\w+$/.test(target));
console.log('\nYour relay is online. On each computer that shares goals, run:\n');
console.log(`  goaal share relay ${address ? (address.startsWith('https://') ? address : `https://${address}`) : 'https://<the address above>'}`);
