// The signature of a release: scripts/sign-release.ts makes it, and the installers check it. With a key that is only for this test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, sign as signBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const keyIn = (text: string): string | undefined => /^\$?RELEASE_KEY *= *'([^']*)'$/m.exec(text)?.[1];

test('both installers have the same release key', () => {
  const [sh, ps1] = ['install.sh', 'install.ps1'].map(name => keyIn(readFileSync(join(root, 'packages/app/public', name), 'utf8')));
  assert.notEqual(sh, undefined);
  assert.equal(sh, ps1);
  if (sh) assert.equal(createPublicKey({ key: Buffer.from(sh, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyDetails?.modulusLength, 3072);
});

test('install.sh only installs what the release key signed', { skip: process.platform === 'win32' && 'install.ps1 is tested in release.yml' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'goaal-installer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const [release, installers] = [join(home, 'release'), join(home, 'installers')];
  for (const folder of [release, installers]) mkdirSync(folder);
  for (const name of ['install.sh', 'install.ps1']) copyFileSync(join(root, 'packages/app/public', name), join(installers, name));

  const env = { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh', GOAAL_INSTALLERS: installers, GOAAL_RELEASE_PASSPHRASE: 'only for this test' };
  const sign = (...args: string[]) => spawnSync(process.execPath, [join(root, 'scripts/sign-release.ts'), ...args], { env, encoding: 'utf8' });
  const made = sign('new-key');
  assert.equal(made.status, 0, made.stderr);
  const key = keyIn(readFileSync(join(installers, 'install.sh'), 'utf8'))!;
  assert.ok(key);
  assert.equal(keyIn(readFileSync(join(installers, 'install.ps1'), 'utf8')), key);
  // install.ps1 takes the modulus from these places.
  const der = Buffer.from(key, 'base64');
  assert.equal(der.length, 422);
  assert.equal(der.subarray(33, 417).toString('base64url'), createPublicKey({ key: der, format: 'der', type: 'spki' }).export({ format: 'jwk' }).n);
  assert.match(readFileSync(join(home, '.goaal-release/key.pem'), 'utf8'), /ENCRYPTED/);
  assert.notEqual(sign('new-key').status, 0);

  // Version 2.0.0 has its server inside, so the installer asks npm for nothing.
  const asset = `goaal-${process.platform}-${process.arch}`;
  const sums = join(release, 'SHA256SUMS');
  const program = (version: string): void => {
    const text = `#!/bin/sh\necho ${version}\n`;
    writeFileSync(join(release, asset), text);
    writeFileSync(sums, `${createHash('sha256').update(text).digest('hex')}  ${asset}\n`);
  };
  const installed = join(home, 'bin/goaal');
  const install = (more: Record<string, string> = {}) => {
    rmSync(dirname(installed), { recursive: true, force: true });
    const run = spawnSync('sh', [join(installers, 'install.sh')], {
      env: { ...env, GOAAL_DOWNLOAD_URL: `file://${release}`, GOAAL_INSTALL_DIR: dirname(installed), GOAAL_NO_MODIFY_PATH: '1', GOAAL_RELEASE_KEY: key, ...more }, encoding: 'utf8',
    });
    assert.equal(existsSync(installed), run.status === 0, run.stderr);
    return run.status === 0 ? 'installed' : run.stderr;
  };

  program('2.0.0');
  assert.match(install(), /has no signature/);
  const signed = sign(release);
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(install(), 'installed');
  assert.equal(install({ GOAAL_VERSION: 'v2.0.0' }), 'installed');
  // An old release that was signed once, in the place of another one.
  assert.match(install({ GOAAL_VERSION: '2.0.1' }), /asked for Goaal 2\.0\.1 but got '2\.0\.0'/);

  // Without openssl, Node.js checks it.
  const few = join(home, 'few');
  mkdirSync(few);
  for (const name of ['sh', 'awk', 'sed', 'grep', 'tr', 'cut', 'uname', 'mktemp', 'rm', 'mv', 'cp', 'mkdir', 'chmod', 'basename', 'dirname', 'curl', 'fold', 'cat', process.platform === 'darwin' ? 'sysctl' : 'sha256sum', 'shasum', 'perl']) {
    const found = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
    if (found.startsWith('/')) symlinkSync(found, join(few, name));
  }
  assert.match(install({ PATH: few }), /openssl or Node\.js is needed/);
  symlinkSync(process.execPath, join(few, 'node'));
  assert.equal(install({ PATH: few }), 'installed');

  // Someone else's program, with the right checksum.
  writeFileSync(join(release, asset), '#!/bin/sh\necho 2.0.0 # not ours\n');
  writeFileSync(sums, `${createHash('sha256').update(readFileSync(join(release, asset))).digest('hex')}  ${asset}\n`);
  for (const PATH of [env.PATH!, few]) assert.match(install({ PATH }), /not from Goaal/);
  // And with a signature, from another key.
  const other = join(home, 'other.pem');
  writeFileSync(other, generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const theirs = signBytes('sha256', readFileSync(sums), readFileSync(other, 'utf8'));
  writeFileSync(`${sums}.sig`, theirs);
  for (const PATH of [env.PATH!, few]) assert.match(install({ PATH }), /not from Goaal/);
  // This computer's own folder, when nobody named a key.
  assert.equal(install({ GOAAL_RELEASE_KEY: '' }), 'installed');

  // Whoever signs with a key that people don't have hears that at once.
  const wrong = spawnSync(process.execPath, [join(root, 'scripts/sign-release.ts'), release], { env: { ...env, GOAAL_RELEASE_KEY_FILE: other }, encoding: 'utf8' });
  assert.match(wrong.stderr, /another key/);
  assert.deepEqual(readFileSync(`${sums}.sig`), theirs);
});
