import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKey, makeCode, makeLink, parseCode, parseInvite } from '../../src/local/share-crypto.ts';

const share = { relay: 'https://relay.example.com', shareId: 'AbCdEfGhIjKlMnOpQrStUvWx_-1234', key: generateKey() };
const INCOMPLETE = /This code is incomplete/;
const TYPO = /This code has a typo/;
const NOT_CODE = /not a Goaal share code/;

test('a share code holds the share ID, key and relay, and reads back', () => {
  const code = makeCode(share);
  assert.match(code, /^GOAAL-[0-9A-HJKMNP-TV-Z]+$/, 'one word after GOAAL-, so a double-click selects it');
  assert.deepEqual(parseCode(code), share);
  assert.deepEqual(parseInvite(code), share);
  assert.deepEqual(parseInvite(` https://goaal.app/#join=${code}\n`), share);
  // A local relay with a path also survives.
  const local = { ...share, relay: 'http://localhost:8787/goaal' };
  assert.deepEqual(parseCode(makeCode(local)), local);
});

test('the default relay is left out of the code', () => {
  const full = makeCode(share);
  const short = makeCode(share, share.relay);
  assert.ok(short.length < full.length);
  assert.deepEqual(parseCode(short, share.relay), share);
  assert.deepEqual(parseCode(full, 'https://other.example.com'), share, 'a code with its own relay ignores the default');
  assert.throws(() => parseCode(short), /default relay, but none is set/);
});

test('case, spaces, line breaks and dashes do not matter', () => {
  const code = makeCode(share);
  const body = code.slice('GOAAL-'.length);
  const grouped = `  goaal-${body.toLowerCase().match(/.{1,5}/g)!.join('-')}\n`;
  assert.deepEqual(parseCode(grouped), share);
  assert.deepEqual(parseCode(`GOAAL-${body.slice(0, 40)}\n  ${body.slice(40)}`), share);
  // Crockford base32 reads O as 0 and I or L as 1.
  const lookalike = `GOAAL-${body.replace(/0/g, 'O').replace(/1/g, 'l')}`;
  assert.deepEqual(parseCode(lookalike), share);
});

test('a typo is caught', () => {
  const code = makeCode(share);
  for (const at of [7, 20, 60, code.length - 1]) {
    const swapped = code[at] === 'A' ? 'B' : 'A';
    assert.throws(() => parseCode(code.slice(0, at) + swapped + code.slice(at + 1)), TYPO, `change at ${at}`);
  }
  assert.throws(() => parseCode(`${code.slice(0, 20)}U${code.slice(21)}`), TYPO, 'U is not in the alphabet');
  assert.throws(() => parseCode(`${code}Q`), TYPO, 'extra characters');
  // Every other character in the last place is a typo, even where it only changes unused bits.
  for (const last of '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.replace(code.at(-1)!, '')) assert.throws(() => parseCode(code.slice(0, -1) + last), TYPO, `last ${last}`);
});

test('a cut-short code says it is incomplete', () => {
  const code = makeCode(share);
  for (const end of ['GOAAL-'.length, 8, 30, code.length - 1]) assert.throws(() => parseCode(code.slice(0, end)), INCOMPLETE, `cut at ${end}`);
});

test('a code with the wrong prefix is not a code', () => {
  const code = makeCode(share);
  for (const text of ['', 'hello', code.replace('GOAAL-', 'GOAL-'), code.replace('GOAAL-', ''), code.replace('GOAAL-', 'GOAAL_')]) {
    assert.throws(() => parseCode(text), NOT_CODE, text);
  }
});

test('a code from a newer version asks to update Goaal', () => {
  // Version 2 with a valid check: build it by hand.
  const bytes = [2, 0, 0, 1, 2, 3];
  const crc = (data: number[]) => {
    let value = 0xffffffff;
    for (const byte of data) {
      value ^= byte;
      for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return (value ^ 0xffffffff) >>> 0;
  };
  const check = crc(bytes);
  const all = [...bytes, check >>> 24, (check >>> 16) & 255, (check >>> 8) & 255, check & 255];
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bits = all.map(byte => byte.toString(2).padStart(8, '0')).join('');
  const text = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0').match(/.{5}/g)!.map(chunk => alphabet[parseInt(chunk, 2)]).join('');
  assert.throws(() => parseCode(`GOAAL-${text}`), /newer version of Goaal/);
  // Without a valid check, the same change is a typo.
  assert.throws(() => parseCode(`GOAAL-${text.slice(0, -1)}${text.at(-1) === '0' ? '1' : '0'}`), TYPO);
});

test('old share links still work', () => {
  const link = makeLink(share.relay, share.shareId, share.key);
  assert.deepEqual(parseInvite(link), share);
  assert.deepEqual(parseInvite(`  ${link}\n`), share);
  assert.throws(() => parseInvite(link.replace(/#.*/, '')), /complete Goaal share link/);
});

test('the room proof is derived from the key and share ID, and its verifier from the proof', async () => {
  const { deriveRoomAuth, roomVerifier } = await import('../../src/local/share-crypto.ts');
  const proof = await deriveRoomAuth(share.key, share.shareId);
  assert.match(proof, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await deriveRoomAuth(share.key, share.shareId), proof, 'the same every time');
  assert.notEqual(await deriveRoomAuth(share.key, `${share.shareId}x`), proof, 'bound to the share ID');
  assert.notEqual(await deriveRoomAuth(generateKey(), share.shareId), proof, 'bound to the key');
  assert.notEqual(proof, share.key);
  // A fixed vector, so the Worker (packages/relay/test/helpers.ts) and Goaal agree.
  assert.equal(await deriveRoomAuth('A'.repeat(43), 'AbCdEfGhIjKlMnOpQrStUvWx'), '3nZCjw418XVRdzFZiVVUHJj-yM8coqxON8PDD_q7TsQ');
  assert.match(await roomVerifier(proof), /^[A-Za-z0-9_-]{43}$/);
});
