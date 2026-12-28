// The time a pairing code lasts, and which hosted addresses are allowed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPairing, CODE_TTL_MS } from '../../src/local/pairing.ts';
import { DEFAULT_HOSTED_URL, validHostedUrl } from '../../src/local/settings.ts';

const SITE = 'https://goals.example';

test('pairing codes expire', async t => {
  const root = await mkdtemp(join(tmpdir(), 'goaal pairing '));
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.now();
  const pairing = createPairing(root, { now: () => now });
  const { code } = await pairing.createCode();
  now += CODE_TTL_MS + 1;
  assert.equal(await pairing.redeem(code, SITE), null);
});

test('hosted addresses must be https, except on localhost', () => {
  assert.equal(validHostedUrl('https://goals.example/app'), 'https://goals.example/app/');
  assert.equal(validHostedUrl('http://site.localhost:4396/Goaal/#x'), 'http://site.localhost:4396/Goaal/');
  assert.throws(() => validHostedUrl('http://goals.example/'), /https/);
  assert.throws(() => validHostedUrl('not a url'), /valid/);
  assert.match(DEFAULT_HOSTED_URL, /^https:\/\/.+\/$/);
});
