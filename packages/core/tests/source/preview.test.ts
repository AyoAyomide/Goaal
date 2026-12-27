// Starting the app with other files than its own, and which running version is older.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { isOlderVersion, startPreview, stopPreview, previewStatus } from '../../src/local/preview.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../../cli/bin/goaal.ts', import.meta.url));

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'goaal preview '));
  const directory = join(root, 'goals');
  const distDirectory = join(root, 'dist');
  await mkdir(distDirectory);
  await writeFile(join(distDirectory, 'index.html'), '<h1>Goaal preview</h1>');
  await writeFile(join(distDirectory, 'app.js'), 'console.log("Goaal");');
  const env = { ...process.env, GOAAL_DATA_DIR: directory, GOAAL_APP_SERVER: '0' };
  const cli = async (...args: string[]) => {
    const result = await exec(process.execPath, [cliPath, ...args], { env, cwd: tmpdir(), timeout: 20000 });
    return result.stdout;
  };
  t.after(async () => {
    await stopPreview({ directory });
    await rm(root, { recursive: true, force: true });
  });
  return { directory, distDirectory, cli };
}

test('preview reports busy ports, missing assets, and invalid CLI ports without starting', async t => {
  const options = await fixture(t);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(startPreview({ ...options, port: (server.address() as AddressInfo).port }), /already in use/);
  assert.equal((await previewStatus(options)).running, false);
  await assert.rejects(startPreview({ ...options, port: 0, distDirectory: join(options.directory, 'missing') }), /preview is missing/);
  for (const value of ['0', '65536', 'bad', '4.5']) {
    await assert.rejects(options.cli('start', '--no-open', '--port', value), /Port must be/);
  }
});

test('only an older running Goaal is replaced', () => {
  assert.equal(isOlderVersion(undefined, '2.0.0'), true);
  assert.equal(isOlderVersion('1.9.10', '1.10.0'), true);
  assert.equal(isOlderVersion('2.0.0', '2.0.0'), false);
  assert.equal(isOlderVersion('2.1.0', '2.0.0'), false);
});
