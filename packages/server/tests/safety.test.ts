import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';

test('app pages send security headers', async t => {
  const { url } = goaal(t);
  const { status, headers } = await fetch(await url());
  assert.equal(status, 200);
  assert.match(headers.get('content-security-policy')!, /script-src 'self'/);
  assert.match(headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
});
