// The /api routes: what each path and method answers, and bodies that are too large or cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppHandler } from '../../src/node/app-server.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';



test('the app server checks the host and the site before any route, however the address is written', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-app-'));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const goals = await openOwnGoals(directory);
  server.on('request', createAppHandler({ goals, distDirectory: directory, port }));
  t.after(async () => { server.closeAllConnections(); server.close(); goals.close(); await rm(directory, { recursive: true, force: true }); });
  // Sent as they are: fetch would tidy the address first.
  const status = (path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
    httpRequest({ port, host: '127.0.0.1', path, headers }, answer => { answer.resume(); resolve(answer.statusCode!); }).on('error', reject).end();
  });
  for (const path of ['/api/workspace', '/x/../api/workspace', '/api/%77orkspace']) {
    assert.equal(await status(path), 200, path);
    assert.equal(await status(path, { Host: `evil.example:${port}` }), 421, path);
    assert.equal(await status(path, { Origin: 'https://evil.example' }), 403, path);
    assert.equal(await status(path, { Origin: 'https://goaal.app' }), 403, path);
  }
  for (const bad of ['//', '//evil.example/api/workspace', 'http://evil.example/api/workspace']) {
    assert.equal(await status(bad), 400, bad);
  }
});
