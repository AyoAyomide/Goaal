// Signs a release, so that the installers only take programs from someone who has the release key. See docs/releasing.md.
//
//   node scripts/sign-release.ts new-key     makes the key, once, and puts its public half in both installers
//   node scripts/sign-release.ts <folder>…   signs SHA256SUMS in each folder: it makes SHA256SUMS.sig
//
// Options (environment variables):
//   GOAAL_RELEASE_KEY_FILE     where the private key is (default: ~/.goaal-release/key.pem). Never in this repository.
//   GOAAL_RELEASE_PASSPHRASE   its passphrase, for tests. Without it, this asks.
//   GOAAL_INSTALLERS           the folder with the installers, for tests
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const INSTALLERS = process.env.GOAAL_INSTALLERS || fileURLToPath(new URL('../packages/app/public', import.meta.url));
const KEY_FILE = process.env.GOAAL_RELEASE_KEY_FILE || join(homedir(), '.goaal-release', 'key.pem');
const KEY_LINE = /^(\$?RELEASE_KEY *= *)'([^'\r\n]*)'/m;
const SHORTEST_PASSPHRASE = 12;

async function ask(question: string): Promise<string> {
  if (process.env.GOAAL_RELEASE_PASSPHRASE) return process.env.GOAAL_RELEASE_PASSPHRASE;
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal: it asks for the passphrase.');
  process.stdout.write(question);
  // Nothing of what is typed is shown.
  const lines = createInterface({ input: process.stdin, output: new Writable({ write: (_part, _encoding, done) => done() }), terminal: true });
  try { return await lines.question(''); } finally { lines.close(); process.stdout.write('\n'); }
}

async function makeKey(): Promise<void> {
  if (existsSync(KEY_FILE)) throw new Error(`${KEY_FILE} is there already. People have its public half, so it must stay.`);
  const files = ['install.sh', 'install.ps1'].map(name => join(INSTALLERS, name));
  const texts = files.map(file => readFileSync(file, 'utf8'));
  for (const [index, text] of texts.entries()) if (!KEY_LINE.test(text)) throw new Error(`${files[index]} has no line for the key.`);
  const passphrase = await ask('A passphrase for the release key: ');
  if (passphrase.length < SHORTEST_PASSPHRASE) throw new Error(`The passphrase needs ${SHORTEST_PASSPHRASE} letters or more. No key was made.`);
  if (await ask('The same once more: ') !== passphrase) throw new Error('That was not the same. No key was made.');
  // RSA, because every openssl and Windows PowerShell 5.1 can check it.
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  });
  mkdirSync(dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(KEY_FILE, privateKey, { mode: 0o600, flag: 'wx' });
  for (const [index, text] of texts.entries()) writeFileSync(files[index]!, text.replace(KEY_LINE, (_line, start: string) => `${start}'${publicKey.toString('base64')}'`));
  console.log(`The private key is ${KEY_FILE}. Keep a copy of it and of the passphrase in a safe place, and never in the repository.`);
  console.log('Both installers have the public half now. Sign the releases that people can install before these installers go online.');
}

async function signReleases(folders: string[]): Promise<void> {
  const releases = folders.map(folder => ({ folder, sums: readFileSync(join(folder, 'SHA256SUMS')) }));
  const pinned = KEY_LINE.exec(readFileSync(join(INSTALLERS, 'install.sh'), 'utf8'))?.[2];
  if (!pinned) throw new Error('install.sh has no release key yet. Run this with new-key first.');
  const key = { key: readFileSync(KEY_FILE, 'utf8'), passphrase: await ask('The passphrase of the release key: ') };
  for (const { folder, sums } of releases) {
    const signature = sign('sha256', sums, key);
    if (!verify('sha256', sums, { key: Buffer.from(pinned, 'base64'), format: 'der', type: 'spki' }, signature)) throw new Error('The installers have another key, so they would refuse this signature. Nothing was signed.');
    writeFileSync(join(folder, 'SHA256SUMS.sig'), signature);
    console.log(`Signed: ${join(folder, 'SHA256SUMS.sig')}`);
  }
}

const what = process.argv.slice(2);
try {
  if (!what.length) throw new Error('Say new-key, or the folder with SHA256SUMS.');
  await (what[0] === 'new-key' ? makeKey() : signReleases(what));
} catch (error) {
  console.error(`sign-release: ${(error as Error).message}`);
  process.exitCode = 1;
}
