import { request } from 'node:http';
import type { Computer, Json, Scenario } from '../scenario.ts';
import { sha256 } from '../scenario.ts';
import { ODD, PIXEL } from './goals.ts';

const HOSTED = 'https://goaal.app';
const bytes = 'application/octet-stream';

// The background app's own commands, its web app and its local API.
export async function api(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  await c.cli('status');
  await c.cli('stop');
  await c.cli('events', '--once');
  await c.cli('start', '--no-open', '--hosted', '--local');
  await c.cli('start', '--no-open');
  await c.cli('start', '--no-open');
  await c.cli('--no-open');
  await c.cli('start', '--no-open', '--port', '1');
  await c.cli('start', '--no-open', '--port', 'x');
  await c.cli('status');

  s.note('The web app');
  for (const path of ['/', '/any/page', '/sw.js', '/manifest.webmanifest', '/missing.js', '/%', '/../package.json', '/%2e%2e/package.json', '/%2e%2e%2fpackage.json']) await c.http('GET', path, { keepBody: false });
  await c.http('HEAD', '/');
  await c.http('POST', '/', { body: {} });
  await c.http('GET', '/', { host: 'goaal.example' });

  s.note('Settings and goals');
  await c.http('GET', '/api/info');
  await c.http('POST', '/api/info', { body: {} });
  await c.http('GET', '/api/settings');
  await c.http('PUT', '/api/settings', { body: { open: 'hosted' } });
  await c.http('PUT', '/api/settings', { body: { open: 'elsewhere' } });
  await c.http('PUT', '/api/settings');
  await c.http('DELETE', '/api/settings');
  await c.http('GET', '/api/workspace');
  await c.cli('goal', 'create', 'From the command');
  const first = (await c.http('GET', '/api/workspace')).json;
  const goal = first.workspace.tabs[0];
  const edited = structuredClone(first);
  edited.workspace.tabs[0].tree.children = [{ id: 'node_web', title: ODD, completed: false, collapsed: false, deadline: null, children: [], madeUp: { z: 1, a: [null, 1.5e300, -0] } }];
  const saved = (await c.http('PUT', '/api/workspace', { body: edited })).json;
  await c.http('PUT', '/api/workspace', { body: edited });
  s.note('Two saves from the same revision, each to another goal');
  const two = structuredClone(saved);
  two.workspace.tabs.push({ id: 'tab_web', tree: { id: 'node_root', title: 'From the web app', completed: false, collapsed: false, deadline: null, children: [] } });
  await c.http('PUT', '/api/workspace', { body: { ...two, changes: { goals: ['tab_web'], order: true } } });
  const stale = structuredClone(saved);
  stale.workspace.tabs[0].tree.title = 'Renamed from an older revision';
  await c.http('PUT', '/api/workspace', { body: { ...stale, changes: { goals: [goal.id], order: false } } });
  await c.http('PUT', '/api/workspace', { body: { ...stale, changes: { goals: [goal.id], order: false } } });
  for (const body of ['{"revision":', '[]', '{}', '"text"', { revision: -1, workspace: saved.workspace }, { revision: 1, workspace: { tabs: 'none' } }, { revision: 1, restore: {} }, { revision: 1, restore: { goalId: '../x', version: 'x' } }]) await c.http('PUT', '/api/workspace', { body });
  await c.http('PUT', '/api/workspace', { body: saved, type: 'text/plain' });
  await c.http('PUT', '/api/workspace', { body: 'x'.repeat(33 * 1024 * 1024) });
  const heavy = structuredClone((await c.http('GET', '/api/workspace')).json);
  heavy.workspace.tabs[1].tree.children = Array.from({ length: 300 }, (_, index) => ({ id: `node_heavy_${index}`, title: 'Heavy', completed: false, collapsed: false, deadline: null, children: [], notes: 'é'.repeat(20_000) }));
  s.note('A goal of more than 5 MB');
  await c.http('PUT', '/api/workspace', { body: JSON.stringify(heavy) });

  s.note('Earlier versions');
  const { versions } = (await c.http('GET', `/api/goal-history?goalId=${goal.id}`)).json;
  const oldest = versions.at(-1).id;
  await c.http('GET', `/api/goal-history?goalId=${goal.id}&version=${oldest}`);
  await c.http('GET', `/api/goal-history?goalId=${goal.id}&version=missing`);
  await c.http('GET', '/api/goal-history?goalId=tab_missing');
  await c.http('GET', '/api/goal-history');
  const { revision } = (await c.http('GET', '/api/workspace')).json;
  await c.http('PUT', '/api/workspace', { body: { revision: revision - 1, restore: { goalId: goal.id, version: oldest } } });
  await c.http('PUT', '/api/workspace', { body: { revision, restore: { goalId: goal.id, version: 'missing' } } });
  await c.http('PUT', '/api/workspace', { body: { revision, restore: { goalId: goal.id, version: oldest } } });

  s.note('Chats and work');
  const task = (await c.cli('task', 'add', 'Work on this', '--tab', goal.id)).added.id;
  await c.cli('chat', 'create', task, '--request', 'Do it', '--accept', 'Done');
  for (const text of ['One', 'Two blue boxes', 'Three']) await c.cli('chat', 'send', task, '--text', text);
  const work = await c.cli('task', 'start', task, '--provider', 'claude', '--name', 'max');
  for (const query of [`goalId=${goal.id}`, `goalId=${goal.id}&limit=2`, `goalId=${goal.id}&search=blue%20boxes`, `goalId=${goal.id}&limit=1&post=msg_missing`, `goalId=${goal.id}&limit=0`, 'goalId=../x', 'goalId=tab_missing', '']) await c.http('GET', `/api/chats?${query}`);
  await c.http('GET', `/api/work?goalId=${goal.id}`);
  await c.http('GET', '/api/work?goalId=../x');
  await c.http('GET', '/api/work');
  await c.http('POST', '/api/chats', { body: { goalId: goal.id, sendBack: task } });
  await c.cli('goal', 'review', goal.id, '--on');
  await c.http('POST', '/api/chats', { body: { goalId: goal.id, sendBack: task } });
  await c.cli('task', 'finish', task, '--agent', work.agentId, '--claim', work.claim.id, '--summary', 'Done', '--check', 'Done=looked at it');
  const { thread } = (await c.quiet('chat', 'show', task)).json;
  await c.cli('task', 'finish', task, '--agent', work.agentId, '--claim', work.claim.id, '--summary', 'Done', '--check', 'Done=looked at it', '--read', thread.messages.at(-1).id);
  await c.http('POST', '/api/chats', { body: { goalId: goal.id, sendBack: task } });
  await c.http('POST', '/api/chats', { body: { goalId: goal.id } });
  await c.http('GET', `/api/work?goalId=${goal.id}`);

  s.note('Images');
  const pixel = Buffer.from(PIXEL, 'base64');
  const { sha256: image } = (await c.http('POST', '/api/attachments', { body: pixel, type: bytes })).json;
  await c.http('GET', `/api/attachments/${image}`);
  await c.http('HEAD', `/api/attachments/${image}`);
  await c.http('GET', `/api/attachments/${sha256('missing')}`);
  await c.http('GET', '/api/attachments/..%2f..%2fworkspace.json');
  await c.http('POST', '/api/attachments', { body: 'not an image', type: bytes });
  await c.http('POST', '/api/attachments', { body: pixel, type: 'image/png' });
  await c.http('POST', '/api/attachments', { body: Buffer.alloc(1024 * 1024 + 1), type: bytes });
  await c.http('GET', '/api/nothing');

  s.note('Other sites, and pairing');
  await c.cli('pair');
  await c.cli('unpair');
  const code = /Pairing code: (\S+)/.exec((await c.quiet('pair')).out)![1];
  s.mask.hide(code, 'code');
  s.mask.hide(code.toLowerCase(), 'code in small letters');
  for (const origin of ['https://evil.example', 'null', `http://localhost:${c.port}`, `http://127.0.0.1:${c.port}`]) {
    await c.http('GET', '/api/workspace', { headers: { origin }, keepBody: false });
    await c.http('PUT', '/api/workspace', { headers: { origin }, body: {} });
  }
  const hosted = { origin: HOSTED };
  await c.http('OPTIONS', '/api/workspace', { headers: { ...hosted, 'access-control-request-private-network': 'true' } });
  await c.http('OPTIONS', '/', { headers: hosted });
  await c.http('GET', '/api/info', { headers: hosted });
  await c.http('GET', '/api/workspace', { headers: hosted });
  await c.http('GET', '/api/pair', { headers: hosted });
  await c.http('POST', '/api/pair', { headers: hosted, body: { code: 'WRONG234' } });
  await c.http('POST', '/api/pair', { headers: hosted, body: '{"code":' });
  await c.http('POST', '/api/pair', { headers: hosted, body: 'x'.repeat(5000) });
  const { token } = (await c.http('POST', '/api/pair', { headers: hosted, body: { code: ` ${code.toLowerCase()} ` } })).json;
  s.mask.hide(token, 'token');
  await c.http('POST', '/api/pair', { headers: hosted, body: { code } });
  const paired = { ...hosted, authorization: `Bearer ${token}` };
  await c.http('GET', '/api/info', { headers: paired });
  await c.http('GET', '/api/workspace', { headers: paired });
  await c.http('PUT', '/api/settings', { headers: paired, body: { open: 'local' } });
  await c.http('GET', '/api/info', { headers: { ...hosted, authorization: 'Bearer wrong' } });
  await c.cli('unpair');
  await c.http('GET', '/api/workspace', { headers: paired });

  s.note('Changes as they happen');
  await events(s, c);

  s.note('What opens in the browser');
  await c.cli('config', 'set', 'open', 'local');
  await c.cli('start');
  await c.cli('start', '--hosted');
  await c.cli('pair', '--open');
  s.add({ do: 'file', on: c.name, name: 'opened.txt', text: c.read('opened.txt')! });
  await c.cli('stop');
  await c.cli('status');
  c.saveData();
}

// The event stream: which events come after which change.
async function events(s: Scenario, c: Computer): Promise<void> {
  const found: Json[] = [];
  const at = Date.now();
  let head: Json;
  const until = async (count: number) => { for (let wait = 0; found.length < count && wait < 200; wait++) await new Promise(resolve => setTimeout(resolve, 50)); };
  const stream = request({ host: '127.0.0.1', port: c.port, path: '/api/events' }, res => {
    head = { status: res.statusCode, type: res.headers['content-type'], cache: res.headers['cache-control'] };
    let buffer = '';
    res.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\n\n')) >= 0;) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        if (data) found.push(JSON.parse(data));
        buffer = buffer.slice(end + 2);
      }
    });
    res.on('error', () => {});
  });
  stream.on('error', () => {});
  stream.end();
  await until(1);
  const once = c.run(['events', '--once']);
  await new Promise(resolve => setTimeout(resolve, 1000));
  await c.quiet('goal', 'rename', 'Renamed for an event', '--tab', 'tab_web');
  await once;
  await new Promise(resolve => setTimeout(resolve, 1000));
  stream.destroy();
  // How many ticks one change gives depends on timing, so only which ones came is kept.
  const kinds = [...new Set(found.map(({ id: _id, timestamp: _timestamp, ...event }) => JSON.stringify(event)))].map(text => JSON.parse(text));
  s.add({ do: 'http', on: c.name, method: 'GET', path: '/api/events', status: head.status, answerHeaders: head, fields: Object.keys(found[0]), events: kinds }, at);
  const { code, out } = await once;
  const last = JSON.parse(out.trim().split('\n').at(-1)!);
  s.add({ do: 'command', on: c.name, args: ['events', '--once'], exit: code, last: { ...last, id: '<id>' } }, at);
}
