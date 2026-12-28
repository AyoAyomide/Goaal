// Small protections against text and requests from people a goal is shared with.
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { goaal, relay } from './program.ts';
import { deriveRoomAuth, generateKey, roomVerifier } from '../src/local/share-crypto.ts';
import { readFile } from 'node:fs/promises';
import { returnsStoredContent } from '../src/shared/content-notice.ts';

test('a member ID that is also an object method is listed and can be removed', async t => {
  const { url } = await relay(t);
  const shareId = randomBytes(18).toString('base64url');
  const auth = await deriveRoomAuth(generateKey(), shareId);
  const call = async (action: string, body: object, token = '') => {
    const response = await fetch(`${url}/v2/share/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-host-token': token, Authorization: `Goaal ${auth}` }, body: JSON.stringify({ shareId, ...body }),
    });
    return { status: response.status, data: (await response.json()).data };
  };
  const payload = { iv: 'a'.repeat(16), data: 'abcd' };
  const { data: { hostToken } } = await call('create', { memberId: 'h'.repeat(24), payload, verifier: await roomVerifier(auth) });
  for (const memberId of ['propertyIsEnumerable', '__defineGetter__']) {
    assert.equal((await call('update', { memberId, payload, baseVersion: 1 })).status, 403, 'must join before saving');
    assert.equal((await call('read', { memberId, knownVersion: 0 })).status, 200);
    assert.deepEqual((await call('members', {}, hostToken)).data.list.map((member: { memberId: string }) => member.memberId), [memberId]);
    await call('remove', { memberId }, hostToken);
    assert.equal((await call('read', { memberId, knownVersion: 0 })).status, 403);
  }
});

test('goaal tree prints no terminal control codes from titles or notes', async t => {
  const { update, cli } = goaal(t);
  await update(workspace => { workspace.tabs = [{ id: 'tab_a', tree: {
    id: 'root', title: 'Plan\u001b]0;bad\u0007\r\n[x] fake', notes: 'first\u001b[2J\nsecond\tcafé 🎯',
  } }]; });
  const stdout = await cli('tree', 'tab_a');
  assert.doesNotMatch(stdout, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.equal(stdout.trimEnd().split('\n').length, 3);
  assert.match(stdout, /second\tcafé 🎯/);
});

test('agents are warned about stored text in on-call checks', () => {
  for (const name of ['goaal_chat_inbox', 'goaal_chat_on_call', 'goaal_chat_get_thread']) assert.equal(returnsStoredContent(name, {}), true, name);
});

test('the hosted site refuses to be framed', async () => {
  const headers = await readFile(new URL('../../app/public/_headers', import.meta.url), 'utf8');
  assert.match(headers, /^\/\*\n {2}X-Frame-Options: DENY\n {2}Content-Security-Policy: frame-ancestors 'none'$/m);
});
