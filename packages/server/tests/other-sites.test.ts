// Goaal on this computer answers only its own pages. No other site can read or write the goals: not even goaal.app,
// which could until Goaal 2.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { goaal } from './program.ts';

test('no other site may ask anything, goaal.app included', async t => {
  const one = goaal(t, { name: 'sites' });
  const url = await one.url();
  const call = (path: string, origin: string, init: RequestInit = {}) => fetch(url + path, { ...init, headers: { Origin: origin, ...(init.headers as Record<string, string> | undefined) } });
  for (const origin of ['https://goaal.app', 'https://dev.goaal.pages.dev', 'https://evil.example', 'null']) {
    for (const path of ['/api/info', '/api/workspace', '/api/pair', '/api/events', '/']) {
      const response = await call(path, origin, { headers: { Authorization: 'Bearer an-old-pairing-token' } });
      assert.equal(response.status, 403, `${origin} ${path}`);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
    const preflight = await call('/api/workspace', origin, { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Private-Network': 'true' } });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers.get('access-control-allow-private-network'), null);
  }
  assert.deepEqual({ ...await (await fetch(`${url}/api/info`)).json(), version: 'x' }, { app: 'goaal', version: 'x', apiVersion: 3 });
  assert.equal((await fetch(`${url}/api/workspace`)).status, 200);
  assert.equal((await call('/api/workspace', url)).status, 200);
});

test('the settings about goaal.app from Goaal 2.0 are ignored, and the name stays', async t => {
  const one = goaal(t, { name: 'settings' });
  await one.cli('config', 'set', 'name', 'Sam');
  const file = join(one.directory, 'settings.json');
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), open: 'hosted', hostedUrl: 'https://goaal.app/' }));
  assert.deepEqual(await one.cli('config', 'get'), { name: 'Sam' });
  await assert.rejects(one.cli('config', 'set', 'open', 'hosted'), /Unknown setting open\. Use: name/);
  await assert.rejects(one.cli('start', '--hosted'), /unknown option '--hosted'/);
  await assert.rejects(one.cli('pair'), /unknown command 'pair'/);
});
