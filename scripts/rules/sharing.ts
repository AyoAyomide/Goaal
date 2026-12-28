// What the TypeScript version answers to many share codes, links, relay addresses and names, most of
// them odd. scripts/build-rules.ts saves it, and packages/cli/sharing/tests/code.rs asks the Rust version the same.
import { decryptMember, encryptName, generateKey, generateMemberId, makeCode, makeLink, parseInvite, relayUrl } from '../../packages/server/src/local/share-crypto.ts';

type Answer = { value: unknown } | { error: string };
const answer = (ask: () => unknown): Answer => {
  try { return { value: ask() }; } catch (error) { return { error: (error as Error).message }; }
};

// The same numbers every time.
let state = 7;
const random = (): number => { state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff; return state / 0x80000000; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];

const KEY = 'q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA';
const ID = 'AbCdEfGhIjKlMnOpQrStUvWx_-1234';
const DEFAULT = 'https://relay.goaal.app';

const ADDRESSES = [
  '', ' ', 'relay', 'relay.example.com', '//relay.example.com', 'https:relay.example.com', 'https:/relay.example.com', 'https:///relay.example.com', 'https://', 'https://relay.example.com', 'HTTPS://Relay.Example.COM/',
  'https://relay.example.com:443', 'https://relay.example.com:8443//', 'https://relay.example.com:99999', 'https://relay.example.com:', 'https://relay.example.com/a/b///', 'https://relay.example.com/a/../b/./c', 'https://relay.example.com/a b"<>`{}|\\^%zz%41',
  '\n https://relay.example.com \t', '\ufeffhttps://relay.example.com\u00a0', '\u0085https://relay.example.com', 'https://re\nlay.exam\tple.com', '\u0000https://relay.example.com', 'https://bücher.example', 'https://BÜCHER.example/ü?', 'https://xn--bcher-kva.example', 'https://日本語.jp', 'https://a..b', 'https://a_b.example', 'https://%41.example', 'https://exa%mple.com', 'https://ex ample.com', 'https://👍.example', 'https://faß.de', 'https://xn--a',
  'https://user@relay.example.com', 'https://user:pass@relay.example.com', 'https://:pass@relay.example.com', 'https://@relay.example.com', 'https://:@relay.example.com', 'https://relay.example.com?', 'https://relay.example.com#', 'https://relay.example.com?a=1', 'https://relay.example.com/#k=1', 'https://relay.example.com/?#',
  'http://relay.example.com', 'http://localhost', 'http://localhost:8787', 'http://LOCALHOST:80/x/', 'http://localhost.', 'http://localhost.evil.com', 'http://localhost@evil.com', 'http://evil.com#localhost', 'http://sub.localhost', 'http://127.0.0.1:1', 'http://127.1', 'http://0x7f.1', 'http://2130706433', 'http://127.0.0.2', 'http://0.0.0.0', 'http://[::1]:5', 'http://[0:0:0:0:0:0:0:1]', 'http://[::ffff:127.0.0.1]', 'http://[::1', 'http://１２７.０.０.１', 'http://ⓛocalhost', 'https://[::1]', 'https://1.2.3.4.5', 'https://256.1.1.1', 'https://1.2.3',
  'ftp://relay.example.com', 'ws://localhost', 'wss://relay.example.com', 'file:///etc/passwd', 'file://localhost/etc', 'javascript:alert(1)', 'data:text/plain,hi', 'blob:https://relay.example.com/x', 'about:blank', 'https\\://x', 'https:\\\\relay.example.com\\a\\', 'null', 'undefined', '0', '[object Object]', `https://${'a'.repeat(64)}.example`, `https://relay.example.com/${'a'.repeat(300)}`,
];

function links(): string[] {
  const link = makeLink(DEFAULT, ID, KEY);
  return [
    link, ` ${link}\n`, link.toUpperCase(), link.replace('https', 'http'), link.replace('https', 'HtTpS'), link.replace('https', 'ftp'), link.replace('https', 'goaal'), link.replace('https://', '://'), link.replace('https:', '1https:'), link.replace('https:', 'a+b.c-d:'), link.replace('https:', 'ht_tps:'),
    link.replace('/v2', '/x/y/v2'), link.replace('/v2', '/v2/s/v2'), link.replace('/v2', '//v2'), link.replace('/v2/s/', '/v2/s//'), link.replace('/v2/s/', '/v2/S/'), link.replace('/v2/s/', '/v1/s/'), link.replace('#', '/#'), link.replace('#', '?a=b#'), link.replace('#k=', '#?k='), link.replace('#k=', '#??k='), link.replace('#k=', '#a=b&k='), link.replace('#k=', '#k=x&k='), link.replace('#k=', '#k&k='), link.replace('#k=', '##k='), link.replace('#k=', '#%6b='), link.replace('#k=', '#K='), `${link}&k=x`, `${link}+`, `${link}%20`, `${link}=`, `${link} x`, link.replace('#k=', '#k=%71').replace('%71q', '%71'), link.slice(0, -1), link.slice(0, -1) + 'B', link.slice(0, -1) + '_', link.replace(/#.*/, ''), link.replace(/#.*/, '#'), link.replace(ID, ID.slice(0, 15)), link.replace(ID, ID.repeat(3)), link.replace(ID, `${ID}%41`), link.replace(ID, `${ID}.`), link.replace(ID, '..'), link.replace('https://', 'https://me@'), link.replace('relay', 'rélay'),
    ...ADDRESSES.map(address => `${address}/v2/s/${ID}#k=${KEY}`),
  ];
}

const CHARACTERS = [...'0123456789ABCDEFGHJKMNPQRSTVWXYZilou- \n\t_=+/#%?&:@.', '\ufeff', '\u0085', '\u00a0', '\u2028', 'ß', 'ı', 'ſ', 'ŉ', 'ﬁ', 'é', '👍', '０', '\u0000'];
function changed(text: string): string {
  const letters = [...text];
  for (let count = 1 + below(3); count > 0; count--) {
    const at = below(letters.length + 1);
    switch (below(4)) {
      case 0: letters.splice(at, 1); break;
      case 1: letters.splice(at, 0, pick(CHARACTERS)); break;
      case 2: letters[at] = pick(CHARACTERS); break;
      default: letters.length = at;
    }
  }
  return letters.join('');
}

export async function sharing(): Promise<unknown> {
  const shares = [
    { relay: DEFAULT, shareId: ID, key: KEY }, { relay: 'https://relay.example.com', shareId: ID.slice(0, 16), key: generateKey() }, { relay: 'http://localhost:8787/goaal', shareId: 'x'.repeat(64), key: 'A'.repeat(43) },
    { relay: `https://${'r'.repeat(60)}.example/${'p'.repeat(200)}`, shareId: ID, key: KEY }, { relay: 'https://relay.example.com/ü', shareId: ID, key: KEY.slice(0, -1) + 'B' }, { relay: DEFAULT, shareId: 'short', key: KEY }, { relay: DEFAULT, shareId: ID, key: 'short' }, { relay: 'http://evil.example', shareId: ID, key: KEY },
    { relay: '', shareId: ID, key: KEY },
  ];
  const codes = shares.flatMap(share => ['', DEFAULT].map(relay => ({ ...share, default: relay, ...answer(() => makeCode(share, relay)) })));
  const good = codes.flatMap(code => 'value' in code ? [code.value as string] : []);
  const texts = [...links(), ...good, ...good.map(code => code.toLowerCase().replace(/(.{5})/g, '$1-')), '', 'GOAAL', 'GOAAL-', 'goaal-0', 'GOAAL--', 'GO AAL-04', ...ADDRESSES];
  for (let round = 0; round < 3000; round++) texts.push(changed(pick([...good, ...good, ...links().slice(0, 2)])));
  const relays = [...ADDRESSES];
  for (let round = 0; round < 1500; round++) relays.push(changed(pick(ADDRESSES)));

  const names: unknown[] = ['Ada', '  Zoë   日本語  ', 'x'.repeat(100), '👍'.repeat(60), '\u202eevil\u0000person', { kind: 'person', name: 'Sam Rivera' }, { kind: 'person', name: '👍'.repeat(60) }, { kind: 'agent', name: 'Max 2.0', providerHandle: '@Codex' }, { kind: 'agent', name: 'a'.repeat(40), providerHandle: 'p'.repeat(32) }];
  const members = [];
  for (const name of names) {
    const memberId = generateMemberId();
    const payload = await encryptName(KEY, ID, memberId, name as string);
    members.push({ name, memberId, payload, shown: await decryptMember(KEY, ID, memberId, payload) });
  }
  return {
    key: KEY, shareId: ID, codes, members,
    invites: texts.flatMap(text => ['', DEFAULT].map(relay => ({ text, default: relay, ...answer(() => parseInvite(text, relay)) }))),
    relays: relays.map(text => ({ text, ...answer(() => relayUrl(text)) })),
  };
}
