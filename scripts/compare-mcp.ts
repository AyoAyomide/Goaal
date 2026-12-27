#!/usr/bin/env node
// Asks the TypeScript and the Rust MCP server the same, each with its own copy of the data, and stops
// at the first answer that is not the same text. Random IDs and times are replaced first. Then both
// get odd and broken messages.
//
//   cargo build --release
//   node scripts/compare-mcp.ts [calls=2000] [seed=1] [program=target/release/goaal]
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

type Json = any;
const [calls, seed] = [Number(process.argv[2] ?? 2000), Number(process.argv[3] ?? 1)];
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUST = resolve(ROOT, process.argv[4] ?? 'target/release/goaal');
const folder = mkdtempSync(join(tmpdir(), 'goaal-compare-mcp-'));

let state = seed;
const random = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];
const maybe = (chance: number, value: () => Json): Json => random() < chance ? value() : {};

function environment(name: string): Record<string, string> {
  const home = join(folder, name);
  mkdirSync(home, { recursive: true });
  return { PATH: process.env.PATH!, HOME: home, USERPROFILE: home, TZ: 'UTC', GOAAL_DATA_DIR: join(home, 'data'), GOAAL_APP_SERVER: '0', GOAAL_RELAY_URL: 'http://127.0.0.1:9', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
}
const start = (name: string): ChildProcess => name === 'rust'
  ? spawn(RUST, ['mcp'], { env: environment(name), stdio: ['pipe', 'pipe', 'inherit'] })
  : spawn(process.execPath, [join(ROOT, 'packages/cli/bin/goaal.ts'), 'mcp'], { env: environment(name), stdio: ['pipe', 'pipe', 'inherit'] });

class Server {
  readonly child: ChildProcess;
  private readonly names = new Map<string, string>();
  private readonly waiting: ((line: string) => void)[] = [];
  constructor(name: string) {
    this.child = start(name);
    createInterface({ input: this.child.stdout! }).on('line', line => this.waiting.shift()?.(line));
  }
  // The same random ID gets the same name on both sides. Each side gives them in the same order.
  mask(text: string): string {
    return text
      .replace(/\b(node|tab|attachment)_[0-9a-f]{8}-[0-9a-f-]{27}|\brule_[0-9a-f]{12}\b/g, id => this.names.get(id) ?? (this.names.set(id, `<${id.split('_')[0]} ${this.names.size}>`), this.names.get(id)!))
      // Goals get random letters, and now and then those of a deleted goal.
      .replace(/\bgl_[b-z]{3,4}(?=\d|\b)/g, 'gl_<letters>').replace(/(\\?"code\\?":\\?")[b-z]{3,4}\b/g, '$1<letters>')
      .replace(/20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, time => Math.abs(Date.parse(time) - Date.now()) < 120_000 ? '<now>' : time)
      .replace(/("serverInfo":\{"name":"goaal","version":")[^"]+/, '$1<version>');
  }
  ask(message: Json): Promise<string> {
    return new Promise((done, failed) => {
      const timer = setTimeout(() => failed(new Error(`No answer to ${JSON.stringify(message).slice(0, 300)}`)), 20_000);
      this.waiting.push(line => { clearTimeout(timer); done(line); });
      this.child.stdin!.write(`${JSON.stringify(message)}\n`);
    });
  }
}
function same(rust: string, node: string, about: string): void {
  if (rust === node) return;
  const at = Array.from({ length: Math.max(rust.length, node.length) }).findIndex((_, index) => rust[index] !== node[index]);
  const near = (text: string): string => text.slice(Math.max(0, at - 150), at + 200);
  throw new Error(`Different: ${about.slice(0, 1500)}\n  Rust:       ${near(rust)}\n  TypeScript: ${near(node)}`);
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TITLES = ['Buy milk', ' spaces ', 'Zoë 👩‍👩‍👧 日本語', 'half \ud83d', 'İstanbul ΣΑΣ', '"quoted" \\ \n\t', 'fix the blue login', 'gl_bcd12', '\u2028', 'x'.repeat(120)];
const NOTES = ['', ' ', '- [ ] one\n- [x] two', '* [X] done', '```\n- [ ] code\n```\n- [ ] real', 'plain [ text', '> 1. [ ] quoted\r\n> 2. [x] two', 'See [a](#gl_bcd1) and [b](#node_x)', 'blue '.repeat(40), 'half \udc00 - [ ] no', 'x'.repeat(20001)];
const PEOPLE = ['agent:claude:max', 'person:Sam', ' person:Zoë  B ', 'agent:Codex:Max', 'nobody', 'member/abc/person:Eve', 'agent:codex:Max 1'];
const RULES = [['Do not push'], ['Test it', 'test IT', 'Ask first'], [' a\u202eb  c '], Array(31).fill('same'), Array.from({ length: 30 }, (_, index) => `Rule ${index}`)];
const DATES = [null, '2026-05-06', '5 May 2026', 'soon', '2026-01-02T03:04:05+01:00', '+012026-01-01', '2026-01-02T03:04'];
const file = (): Json => pick([
  { name: 'note.md', content: pick(NOTES) }, { name: 'dot.png', content: PNG, encoding: 'base64' }, { name: 'dot.png', content: PNG }, { name: 'dot.gif', content: PNG, encoding: 'base64' },
  { name: 'a/b.md', content: 'x' }, { name: 'run.sh', content: 'echo \u0000' }, { name: 'mark.txt', content: '\ufeffhello' }, { name: 'x.exe', content: '' }, { name: 'dot.png', content: 'a===', encoding: 'base64' },
]);
// Imported data with fields of every kind, also wrong ones.
function tree(depth: number): Json {
  const AT = '2026-01-02T03:04:05.678Z';
  const fields: [string, () => unknown][] = [
    ['notes', () => pick<unknown>([...NOTES.slice(0, 10), 5, true, ['a', null, 1.5], {}])], ['completed', () => pick<unknown>([true, false, 1, 'no', null])], ['collapsed', () => pick([true, false])], ['deadline', () => pick(DATES.filter(date => date !== 'soon'))],
    ['assignee', () => pick<unknown>([...PEOPLE, 5])], ['workers', () => [{ id: 'agent:claude:max', firstAt: AT, lastAt: AT, more: 1 }, { id: 'bad' }]], ['rules', () => [{ id: 'r1', text: ' Test  it ', by: 'person:user' }, { id: 'r1', text: 'again', by: 'person:user' }, 'x']],
    ['review', () => pick(['waiting', 'sent-back', 'odd'])], ['reviewStep', () => pick<unknown>([true, false, 'yes'])], ['attachments', () => pick<unknown>([[], [{ id: 'attachment_1', name: 'n.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content: 'hello', size: 5, createdAt: AT }]])],
    ['shortId', () => pick(['gl_bcd1', 'id_12'])], ['formerIds', () => [{ id: 'id_7' }]], ['id', () => pick(['node_x', 'node_y'])], ['future', () => 1],
  ];
  const made: Json = { title: pick(TITLES) };
  for (const [name, value] of fields) if (random() < 0.15) made[name] = value();
  if (random() < 0.02) made[pick(['title', 'deadline', 'attachments', 'children'])] = pick<unknown>([5, ' ', null, 'soon', 'y'.repeat(10001)]);
  if (depth > 0) made.children = Array.from({ length: below(4) }, () => tree(depth - 1));
  return made;
}

const servers = { node: new Server('node'), rust: new Server('rust') };
type Side = keyof typeof servers;
const sides: Side[] = ['node', 'rust'];
let id = 0;
// Until the chat tools are ported, Rust does not reopen the chat of a task that is sent back, and does not
// refuse to finish a task with rules when nobody says who did it.
let hasChats = true;
async function both(method: string, params: (side: Side) => Json): Promise<Record<Side, Json>> {
  id++;
  const [node, rust] = await Promise.all(sides.map(side => servers[side].ask({ jsonrpc: '2.0', id, method, params: params(side) })));
  const known = hasChats ? node : node.replaceAll(/,\\?"chatReopened\\?":false/g, '');
  same(servers.rust.mask(rust), servers.node.mask(known), `call ${id}, ${method} ${JSON.stringify(params('node'))}`);
  if (node.includes('"type":"image"')) seen.images++;
  if (node.includes(' is now gl_')) seen.moved++;
  return { node: JSON.parse(node), rust: JSON.parse(rust) };
}
const seen = { images: 0, moved: 0 };
const tool = (name: string, args: (side: Side) => Json) => both('tools/call', side => ({ name, arguments: args(side) }));

// The goals of both sides, to name the same task on each.
const goals: Record<Side, Json[]> = { node: [], rust: [] };
async function look(): Promise<void> {
  const answer = await tool('export_workspace', () => ({}));
  for (const side of sides) goals[side] = answer[side].result.structuredContent.workspace.tabs;
}
const nodes = (root: Json): Json[] => [root, ...(root.children ?? []).flatMap(nodes)];
type Name = (side: Side) => string;
// Some tools need a task that has something: a rule, a file or a checkbox.
const NEEDS: Record<string, (node: Json) => unknown> = {
  change_rule: node => node.rules?.length, agree_to_rules: node => node.rules?.length, check_note: node => /\[[ xX]\]/.test(node.notes ?? ''),
  get_attachment: node => node.attachments?.length, remove_attachment: node => node.attachments?.length,
};
function someTask(name: string): { tab: Name; node: Name; rule: Name; file: Name; either: Json; by(): Json } {
  const goal = below(goals.node.length);
  const all = nodes(goals.node[goal].tree);
  const fitting = random() < 0.8 ? all.flatMap((node, index) => NEEDS[name]?.(node) ? [index] : []) : [];
  const place = fitting.length ? pick(fitting) : random() < 0.2 ? 0 : below(all.length);
  const at = (side: Side): Json => nodes(goals[side][goal].tree)[place];
  const form = below(8);
  const node: Name = side => form < 4 ? at(side).shortId : form < 6 ? at(side).id : form === 6 ? at(side).formerIds?.[0]?.id ?? ` ${at(side).shortId.toUpperCase()} ` : pickBad(side);
  const pickBad = (_side: Side): string => ['gl_zzz9', 'node_none', 'id_12', 'g7k2-4nx81p9j3m'][place % 4];
  const tab: Name = side => form % 2 ? goals[side][goal].id : goals[side][goal].tree.shortId;
  return { tab, node, rule: side => at(side).rules?.[0]?.id ?? 'rule_none', file: side => at(side).attachments?.at(-1)?.id ?? 'attachment_none', either: { withTab: random() < 0.4 },
    by: () => hasChats || !nodes(goals.node[goal].tree).some(node => node.rules?.length) ? by() : { by: 'person:Sam' } };
}
const by = (): Json => maybe(0.6, () => ({ by: pick(PEOPLE) }));

type Task = ReturnType<typeof someTask>;
const byGoal = (task: Task): boolean => !task.either.withTab;
const onGoal = (task: Task): boolean => task.either.withTab;
const MAKERS: Record<string, (task: Task) => ((side: Side) => Json) | Record<string, unknown>> = {
  list_goals: () => ({}),
  get_goal_map: task => side => byGoal(task) ? { tabId: task.tab(side) } : { tabId: task.node(side) },
  search_tasks: () => ({ ...maybe(0.8, () => ({ query: pick(['blue', 'Milk', 'gl_bcd12', '@max', 'is:review', 'is:done blue', 'σας', 'i̇stanbul', 'one', '"zoë"', 'half', ' ']) })), ...maybe(0.2, () => ({ assignee: pick(PEOPLE) })), ...maybe(0.2, () => ({ state: pick(['open', 'review', 'complete']) })), ...maybe(0.3, () => ({ limit: pick([1, 3, 200, 0]) })) }),
  create_goal: () => ({ ...maybe(0.8, () => ({ title: pick(TITLES) })), ...maybe(0.4, () => ({ template: pick(['blank', 'webapp', 'skill', 'fitness', 'x']) })), ...maybe(0.3, () => ({ deadline: pick(DATES) })), ...maybe(0.3, () => ({ rules: pick(RULES) })), ...by() }),
  rename_goal: task => { const title = pick(TITLES); return side => ({ tabId: task.tab(side), title }); },
  close_goal: task => side => ({ tabId: task.tab(side) }),
  set_deadline: task => { const deadline = pick(DATES); return side => ({ tabId: task.tab(side), deadline }); },
  add_task: task => { const more = { title: pick(TITLES), ...maybe(0.3, () => ({ completed: true })), ...maybe(0.5, () => ({ notes: pick(NOTES) })), ...maybe(0.2, () => ({ assignee: pick(PEOPLE) })), ...maybe(0.2, () => ({ rules: pick(RULES) })), ...by() }; return side => ({ ...(task.either.withTab ? { tabId: task.tab(side) } : { parentId: task.node(side) }), ...more }); },
  add_rules: task => { const more = { rules: pick(RULES), ...by() }; return side => ({ ...(task.either.withTab ? { tabId: task.tab(side) } : { nodeId: task.node(side) }), ...more }); },
  change_rule: task => { const more = { text: pick([null, 'New text', ' ', 'z'.repeat(501)]), ...by() }; return side => ({ nodeId: task.node(side), ruleId: task.rule(side), ...more }); },
  agree_to_rules: task => side => ({ nodeId: task.node(side), ruleIds: [task.rule(side)] }),
  assign_task: task => { const assignee = pick([null, ...PEOPLE]); return side => ({ nodeId: task.node(side), assignee }); },
  set_notes: task => { const notes = pick(NOTES); return side => ({ nodeId: task.node(side), notes }); },
  add_note: task => { const more = { text: pick([...TITLES, 'two\nlines']), ...maybe(0.6, () => ({ checkbox: true })), ...maybe(0.4, () => ({ done: true })) }; return side => ({ nodeId: task.node(side), ...more }); },
  check_note: task => { const more = { item: pick([1, 1, 2, 9, 0]), ...maybe(0.5, () => ({ done: random() < 0.7 })) }; return side => ({ nodeId: task.node(side), ...more }); },
  rename_node: task => { const title = pick(TITLES); return side => ({ nodeId: task.node(side), title, ...(task.either.withTab ? { tabId: task.tab(side) } : {}) }); },
  set_collapsed: task => { const more = maybe(0.5, () => ({ collapsed: true })); return side => ({ nodeId: task.node(side), ...more }); },
  toggle_task: task => { const more = { ...maybe(0.6, () => ({ completed: random() < 0.6 })), ...task.by() }; return side => ({ nodeId: task.node(side), ...more }); },
  set_task_state: task => { const more = { state: pick(['open', 'review', 'complete']), ...task.by(), ...maybe(0.2, () => ({ reason: 'Again' })) }; return side => ({ nodeId: task.node(side), ...more }); },
  set_review_step: task => { const on = random() < 0.75; return side => ({ tabId: task.tab(side), on }); },
  delete_node: task => side => ({ nodeId: task.node(side) }),
  import_workspace: () => { const goal = tree(3); return { data: pick<Json>([{ workspace: { tabs: [{ tree: goal }, { tree: tree(1) }] } }, { tree: goal }, goal, { tabs: [] }, {}, { workspace: [] }]), ...maybe(0.1, () => ({ mode: 'replace' })) }; },
  add_attachment: task => { const more = file(); return side => ({ targetId: onGoal(task) ? task.tab(side) : task.node(side), ...more }); },
  list_attachments: task => side => ({ targetId: task.node(side) }),
  get_attachment: task => side => ({ targetId: task.node(side), attachmentId: task.file(side) }),
  remove_attachment: task => side => ({ targetId: task.node(side), attachmentId: task.file(side) }),
};
const ACTIONS: Record<string, () => [string, (side: Side) => Json]> = Object.fromEntries(Object.entries(MAKERS).map(([name, make]) => [name, () => {
  const args = make(someTask(name));
  return [name, typeof args === 'function' ? args as (side: Side) => Json : () => args];
}]));

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07', '2030-01-01'];
const hello = (protocolVersion: string): Json => ({ protocolVersion, capabilities: {}, clientInfo: { name: 'compare', version: '1' } });
const list = (name: string, more: Json = {}): Json => ({ jsonrpc: '2.0', method: 'tools/call', params: { name, ...more } });

// Each is one line. Both servers get all of them at once, and then stdin ends.
const ODD: string[] = [
  ...[{}, undefined, { protocolVersion: 'x', capabilities: 5, clientInfo: { name: 3 } }, { ...hello('2024-10-07'), more: 1 }].map(params => ({ method: 'initialize', params })),
  ...[{ _meta: { progressToken: 'a' } }, null, [], { _meta: 5 }, { _meta: { progressToken: 1.5 } }, { _meta: { 'io.modelcontextprotocol/related-task': {} } }].map(params => ({ method: 'ping', params })),
  ...['nope', 'logging/setLevel', 'resources/list', 'prompts/list', 'completion/complete', 'tasks/list', 'notifications/initialized', 'server/discover'].map(method => ({ method })),
  ...[undefined, {}, { name: 5, arguments: [] }, { name: 'nope' }, { name: 'list_goals', arguments: null }, { name: 'list_goals', arguments: 5 }, { name: 'list_goals', task: { ttl: 5 } }, { name: 'list_goals', task: 5 }, { task: {} },
    { name: 'list_goals' }, { name: 'list_goals', arguments: { x: 1 } }, { name: 'rename_goal', arguments: { title: '', x: 1 } }, { name: 'add_note', arguments: { nodeId: 'a', text: 5, done: 'x' } }].map(params => ({ method: 'tools/call', params })),
  { method: 'tools/list', params: { cursor: 5 } }, { method: 'tools/list', params: { cursor: 'x' } },
].map((message, index) => JSON.stringify({ jsonrpc: '2.0', id: index + 1, ...message })).concat([
  '{"jsonrpc":"2.0","id":"text","method":"ping"}', '{"jsonrpc":"2.0","id":-3,"method":"ping"}\r', '  {"jsonrpc":"2.0","id":"space","method":"ping"} ',
  '{"jsonrpc":"2.0","id":1.5,"method":"ping"}', '{"jsonrpc":"2.0","id":null,"method":"ping"}', '{"jsonrpc":"2.0","id":901,"method":"ping","extra":1}', '{"jsonrpc":"1.0","id":902,"method":"ping"}', '{"id":903,"method":"ping"}', '{"jsonrpc":"2.0","id":904}',
  '[{"jsonrpc":"2.0","id":905,"method":"ping"}]', 'not json', '', '{', '\ufeff{"jsonrpc":"2.0","id":906,"method":"ping"}', '5', 'null',
  '{"jsonrpc":"2.0","id":907,"result":{}}', '{"jsonrpc":"2.0","id":908,"error":{"code":1,"message":"x"}}', '{"jsonrpc":"2.0","method":"nope"}', '{"jsonrpc":"2.0","method":"ping"}',
  ...([[910, 910], [911, '911'], ['b', 'b'], [0, 0]] as const).flatMap(([asked, cancelled]) => [JSON.stringify({ ...list('list_goals'), id: asked }), JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: cancelled } })]),
  JSON.stringify({ ...list('list_goals'), id: 912 }), '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":912,"reason":5}}', '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":12345}}',
  JSON.stringify({ ...list('create_goal', { arguments: { title: 'Last' } }), id: 913 }),
]);

async function odd(): Promise<void> {
  // A last line without an end is not a message.
  const input = `${ODD.join('\n')}\n{"jsonrpc":"2.0","id":999,"method":"ping"}`;
  const answers = await Promise.all((['node', 'rust'] as const).map(async side => {
    const child = start(side);
    let out = '';
    child.stdout!.setEncoding('utf8').on('data', text => { out += text; });
    const code = new Promise(done => child.on('close', done));
    child.stdin!.end(input);
    const ended = await code;
    // Answers may come in any order. They are found by their ID.
    return `${ended}\n${servers[side].mask(out.trimEnd().split('\n').sort((a, b) => String(JSON.parse(a).id) < String(JSON.parse(b).id) ? -1 : 1).join('\n'))}`;
  }));
  const [node, rust] = answers.map(text => text.split('\n'));
  for (let line = 0; line < Math.max(node.length, rust.length); line++) same(rust[line] ?? '(nothing)', node[line] ?? '(nothing)', `odd message, answer ${line}: ${node[line]}`);
  console.log(`ok - ${ODD.length} odd messages, ${node.length - 1} answers`);
}

// Tasks that had other IDs before. No tool makes those, so they are written into both databases.
async function movedIds(): Promise<void> {
  const make = { data: { tree: { title: 'Moved', children: [{ title: 'M1', notes: 'x' }, { title: 'M2' }, { title: 'M3' }] } } };
  for (const side of sides) {
    const first = servers[side] = new Server(side);
    await first.ask({ ...list('import_workspace', { arguments: make }), id: 1 });
    first.child.stdin!.end();
    await new Promise(done => first.child.once('close', done));
    const database = new DatabaseSync(join(folder, side, 'data', 'goaal.db'));
    // Two tasks had id_9001, so that one names both.
    for (const [title, ids] of [['M1', ['id_9000', 'id_9001']], ['M2', ['id_9001']], ['M3', ['gl_zzzz7']]] as const) {
      const row = database.prepare('SELECT id, fields, extra FROM tasks WHERE title = ?').get(title) as { id: string; fields: string; extra: string | null };
      database.prepare('UPDATE tasks SET fields = ?, extra = ? WHERE id = ?').run(JSON.stringify([...new Set([...JSON.parse(row.fields), 'formerIds'])]), JSON.stringify({ ...JSON.parse(row.extra ?? '{}'), formerIds: ids.map(id => ({ id })) }), row.id);
    }
    database.close();
    servers[side] = new Server(side);
  }
  await look();
  const count = seen.moved;
  for (const nodeId of ['id_9000', ' ID_9000 ', 'gl_zzzz7', 'id_9001', 'id_9002']) {
    await tool('set_notes', () => ({ nodeId, notes: 'y' }));
    await tool('get_goal_map', () => ({ tabId: nodeId }));
    await tool('add_task', () => ({ parentId: nodeId, tabId: nodeId, title: 'z' }));
    await tool('list_attachments', () => ({ targetId: nodeId }));
  }
  await tool('delete_node', () => ({ nodeId: 'id_9000' }));
  await look();
  if (seen.moved - count < 10) throw new Error(`Only ${seen.moved - count} answers had a note about a moved ID.`);
  console.log(`ok - ${seen.moved - count} notes about a moved ID`);
}

try {
  await odd();
  for (const version of VERSIONS) await both('initialize', () => hello(version));
  await both('tools/list', () => ({}));
  console.log(`ok - ${VERSIONS.length} versions and the list of tools`);
  await tool('list_goals', () => ({}));
  hasChats = !(await servers.rust.ask({ ...list('goaal_chat_get_protocol', { arguments: {} }), id: 0 })).includes('not ported');
  const first = { data: { workspace: { tabs: [{ tree: { title: 'One', children: [{ title: 'A' }, { title: 'B' }] } }, { tree: { title: 'Two', reviewStep: true, children: [{ title: 'C', children: [{ title: 'D' }] }] } }] } } };
  await tool('import_workspace', () => first);
  await look();
  const failed = new Map<string, [number, number]>();
  for (let call = 0; call < calls; call++) {
    const [name, args] = ACTIONS[pick(Object.keys(ACTIONS))]();
    const { node } = await tool(name, args);
    const count = failed.get(name) ?? [0, 0];
    count[node.result?.isError ? 1 : 0]++;
    failed.set(name, count);
    await look();
  }
  console.log(`ok - ${calls} calls gave the same answers and the same goals (worked/refused): ${[...failed].map(([name, [ok, bad]]) => `${name} ${ok}/${bad}`).join(', ')}`);
  console.log(`     among them ${seen.images} images`);
  // Each version reads the folder of the other.
  for (const { child } of Object.values(servers)) { child.stdin!.end(); await new Promise(done => child.once('close', done)); }
  const data = (side: Side): string => join(folder, side, 'data');
  cpSync(data('node'), join(folder, 'swap'), { recursive: true });
  rmSync(data('node'), { recursive: true });
  cpSync(data('rust'), data('node'), { recursive: true });
  rmSync(data('rust'), { recursive: true });
  cpSync(join(folder, 'swap'), data('rust'), { recursive: true });
  const before = goals;
  const [node, rust] = [new Server('node'), new Server('rust')];
  for (const [server, side] of [[node, 'rust'], [rust, 'node']] as const) {
    const answer = JSON.parse(await server.ask({ ...list('export_workspace', { arguments: {} }), id: 1 }));
    same(JSON.stringify(answer.result.structuredContent.workspace.tabs), JSON.stringify(before[side]), 'the goals that the other version saved');
    server.child.stdin!.end();
  }
  console.log('ok - each version reads what the other saved');

  await movedIds();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  for (const { child } of Object.values(servers)) child.kill();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
