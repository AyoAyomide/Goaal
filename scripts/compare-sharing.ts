#!/usr/bin/env node
// Shares goals between the TypeScript and the Rust version, through a relay on this computer, and
// stops at the first difference. Nothing goes over the internet.
//
//   cargo build --release -p goaal-sharing --example share
//   node scripts/compare-sharing.ts [rounds=40] [seed=1]
//
// With the packages of packages/relay installed, GOAAL_WORKER_E2E=1 also uses the Cloudflare relay in
// `wrangler dev`, with its sockets.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../packages/core/src/local/relay.ts';
import * as crypto from '../packages/core/src/local/share-crypto.ts';
import { createShares, startShareWatcher } from '../packages/core/src/local/share-sync.ts';
import { createWorkspaceRepository } from '../packages/core/src/models/workspace-repository.ts';

type Json = Record<string, any>;
type Kind = 'rust' | 'typescript' | 'both';
const [rounds = 40, seed = 1] = process.argv.slice(2).map(Number);
const root = fileURLToPath(new URL('..', import.meta.url));
const RUST = join(root, `target/release/examples/share${process.platform === 'win32' ? '.exe' : ''}`);
// Never the real relay.
delete process.env.GOAAL_RELAY_URL;

let state = seed;
const random = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];

const folders: string[] = [];
const ends: (() => unknown)[] = [];
const folder = (name: string): string => { const path = mkdtempSync(join(tmpdir(), `goaal-compare-${name}-`)); folders.push(path); return path; };

// One program with one data folder, asked for one thing at a time.
interface Program { ask(request: Json): Promise<any>; close(): Promise<void> }

function rust(directory: string): Program {
  const child = spawn(RUST, [directory], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting: ((line: string) => void)[] = [];
  // readline also ends a line at U+2028, which JSON may hold.
  let rest = '';
  child.stdout!.setEncoding('utf8').on('data', (text: string) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    for (const line of lines) waiting.shift()?.(line);
  });
  return {
    async ask(request) {
      const reply = JSON.parse(await new Promise<string>((resolve, reject) => {
        waiting.push(resolve);
        child.once('exit', () => reject(new Error('The Rust program ended.')));
        child.stdin!.write(`${JSON.stringify(request)}\n`);
      })) as Json;
      child.removeAllListeners('exit');
      if (reply.error !== undefined) throw new Error(reply.error);
      return reply.value;
    },
    async close() { const ended = once(child, 'exit'); child.stdin!.end(); await ended; },
  };
}

function typescript(directory: string): Program {
  const repository = createWorkspaceRepository(directory);
  const shares = createShares(repository, { defaultRelay: '' });
  let watcher: ReturnType<typeof startShareWatcher> | undefined;
  return {
    async ask(r) {
      switch (r.do) {
        case 'read': return repository.read();
        case 'swap': { const { conflict, saved } = await repository.compareAndSwap(r.revision, r.workspace); return { conflict, revision: saved?.revision }; }
        case 'share': return shares.share(r.tabId, r.relay, { chats: r.chats === true });
        case 'join': return shares.join(r.code, r.profile);
        case 'updateProfile': return shares.updateProfile(r.tabId, r.profile);
        case 'setChats': return shares.setChats(r.tabId, r.on);
        case 'sync': return shares.sync();
        case 'members': return shares.members(r.tabId);
        case 'remove': return shares.remove(r.tabId, r.memberId);
        case 'setRelay': return shares.setRelay(r.relay);
        case 'stop': return shares.stop(r.tabId);
        case 'leave': return shares.leave(r.tabId);
        case 'status': return shares.status();
        case 'dismissNotices': return shares.dismissNotices();
        case 'watch': watcher = startShareWatcher(shares, { onError: console.error }); return null;
        case 'unwatch': await watcher?.stop(); watcher = undefined; return null;
        case 'localChange': await watcher!.localChange(); return null;
        case 'openSockets': return watcher!.openSockets();
        default: throw new Error(`Unknown request: ${r.do}`);
      }
    },
    async close() { await watcher?.stop(); },
  };
}

// One computer. With `both`, either version does each thing, on the same folder.
class Computer {
  readonly name: string;
  readonly kind: Kind;
  readonly directory: string;
  private readonly programs: Program[];
  constructor(name: string, kind: Kind) {
    this.name = name;
    this.kind = kind;
    this.directory = folder(name);
    this.programs = [...(kind === 'typescript' ? [] : [rust(this.directory)]), ...(kind === 'rust' ? [] : [typescript(this.directory)])];
    ends.push(() => this.close());
  }
  async ask(what: string, request: Json = {}): Promise<any> {
    const value = await pick(this.programs).ask({ do: what, ...request });
    return JSON.parse(JSON.stringify(value ?? null));
  }
  // Both versions at once on one folder: they wait for each other's lock.
  async syncAtOnce(): Promise<void> { await Promise.all(this.programs.map(program => program.ask({ do: 'sync' }))); }
  async close(): Promise<void> { for (const program of this.programs.splice(0)) await program.close(); }
  async edit(change: (workspace: Json) => void): Promise<void> {
    const { revision, workspace } = await this.ask('read');
    const next = workspace ?? { tabs: [] };
    change(next);
    assert.equal((await this.ask('swap', { revision, workspace: next })).conflict, false);
  }
  async goal(tabId: string): Promise<Json> { return (await this.ask('read')).workspace.tabs.find((tab: Json) => tab.id === tabId)?.tree; }
  shares(): Json { return JSON.parse(readFileSync(join(this.directory, 'shares.json'), 'utf8')); }
  async sync(): Promise<void> {
    await this.ask('sync');
    for (const share of this.shares().shares) assert.equal(share.error, undefined, `${this.name}: ${share.error}`);
  }
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const AT = '2026-01-02T03:04:05.678Z';
const id = (kind: string): string => `${kind}_${randomUUID()}`;
const TEXTS = ['Buy milk', 'half \ud83d emoji', '日本語 👩‍👩‍👧', '"quoted" \\ \n\t\u0001', '\u2028 line', '\ufeffmark', 'x'.repeat(300), 'See [this](#gl_bcd1) and `[code](#gl_bcd1)`'];
const image = (): Json => ({ id: id('attachment'), name: 'dot.png', kind: 'image', mime: 'image/png', language: null, encoding: 'base64', content: PNG, size: Buffer.from(PNG, 'base64').length, createdAt: AT });
const newTask = (title: string): Json => ({ id: id('node'), title, completed: false, notes: '', collapsed: false, deadline: null, children: [] });
const newGoal = (title: string): Json => ({ id: id('tab'), tree: { ...newTask(title), children: [newTask('First'), { ...newTask('Second'), children: [newTask('Below')] }] } });

function nodesOf(tree: Json): { node: Json; parent?: Json }[] {
  const found: { node: Json; parent?: Json }[] = [];
  const walk = (node: Json, parent?: Json): void => { found.push({ node, parent }); for (const child of node.children ?? []) walk(child, node); };
  walk(tree);
  return found;
}

function editGoal(tree: Json, by: string): void {
  for (let count = 1 + below(4); count > 0; count--) {
    const nodes = nodesOf(tree);
    const { node, parent } = pick(nodes);
    switch (below(13)) {
      case 0: case 1: case 2: (node.children ??= []).push(newTask(`${by} ${below(1000)}`)); break;
      case 3: node.title = `${by}: ${pick(TEXTS)}`; break;
      case 4: node.notes = pick(TEXTS); break;
      case 5: { const { shortId } = pick(nodes).node; if (shortId) node.notes = `After [that](#${shortId}), \`[not](#${shortId})\``; break; }
      case 6: node.completed = !node.completed; break;
      case 7: if (parent && nodes.length > 4) parent.children = parent.children.filter((child: Json) => child !== node); break;
      case 8: node.assignee = pick(['person:user', 'agent:claude:max', `person:${by}`]); break;
      case 9: node.workers = [{ id: `agent:codex:${by.toLowerCase()}`, firstAt: AT, lastAt: AT }]; break;
      case 10: (node.rules ??= []).push({ id: id('rule'), text: `Rule of ${by}`, by: 'person:user' }); break;
      case 11: (node.attachments ??= []).push(image()); break;
      default: if (node.children?.length > 1) node.children.unshift(node.children.pop()); else node[`new-${by}`] = { b: 1, a: [null, 1.5, 1e21] };
    }
  }
}

// What all members must have the same. The rest is of one computer.
const LOCAL = ['shortId', 'localId', 'sharedIds', 'agreed', 'unconfirmed', 'formerIds', 'collapsed', 'lastNumber'];
function common(value: unknown, me: string[]): unknown {
  if (Array.isArray(value)) return value.map(item => common(item, me));
  if (!value || typeof value !== 'object') return value;
  const node = value as Json;
  return Object.fromEntries(Object.keys(node).sort().filter(key => !LOCAL.includes(key)).map(key => {
    if ((key === 'assignee' || key === 'by') && typeof node[key] === 'string') return [key, node[key].startsWith('member/') ? node[key] : `member/${me[0]}/${node[key]}`];
    if (key === 'workers') return [key, node[key].map((worker: Json) => ({ ...worker, id: worker.id.startsWith('member/') ? worker.id : `member/${me[0]}/${worker.id}` }))];
    if (key === 'notes') return [key, String(node[key]).replace(/#(gl_|node_)[\w-]+/g, '#link')];
    return [key, common(node[key], me)];
  }));
}

async function sameGoal(members: { computer: Computer; tabId: string }[], about: string): Promise<void> {
  const views = [];
  for (const { computer, tabId } of members) {
    const share = computer.shares().shares.find((item: Json) => item.tabId === tabId);
    views.push({ name: computer.name, version: share.version, base: share.base, goal: common(await computer.goal(tabId), [share.memberId]) });
  }
  for (const view of views.slice(1)) {
    assert.equal(view.version, views[0].version, `${about}: ${view.name} has the same version as ${views[0].name}`);
    assert.deepEqual(view.base, views[0].base, `${about}: ${view.name} and ${views[0].name} agree on what was sent`);
    assert.deepEqual(view.goal, views[0].goal, `${about}: ${view.name} and ${views[0].name} have the same goal`);
  }
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(done => server.close(done));
  return port;
}

// A relay that can go away and come back at the same address, also as the other version.
class Relay {
  readonly directory = folder('relay');
  url = '';
  private server?: Server;
  private child?: ChildProcess;
  async start(kind: 'rust' | 'typescript'): Promise<void> {
    const port = this.url ? Number(new URL(this.url).port) : await freePort();
    this.url = `http://127.0.0.1:${port}`;
    if (kind === 'typescript') { this.server = await startRelay({ port, directory: this.directory }); return; }
    this.child = spawn(RUST, ['relay', this.directory, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
    const [line] = await once(createInterface({ input: this.child.stdout! }), 'line') as [string];
    assert.equal(line, this.url);
  }
  async stop(): Promise<void> {
    if (this.server) { this.server.closeAllConnections(); await new Promise(done => this.server!.close(done)); }
    if (this.child) { const ended = once(this.child, 'exit'); this.child.kill(); await ended; }
    this.server = undefined;
    this.child = undefined;
  }
}

// Everything that is encrypted or worked out from the key, made by one version and read by the other.
async function messages(): Promise<void> {
  const program = rust(folder('messages'));
  const ask = (what: string, request: Json) => program.ask({ do: what, ...request });
  for (let round = 0; round < 200; round++) {
    const [key, shareId, memberId] = [crypto.generateKey(), crypto.generateMemberId() + crypto.generateMemberId().slice(0, 6), crypto.generateMemberId()];
    const goal = { format: 'goaal-shared-goal', version: 2, tree: { ...newTask(pick(TEXTS)), notes: pick(TEXTS) }, chats: { shared: true, members: [], list: [] } };
    assert.deepEqual(await ask('decryptGoal', { key, shareId, payload: await crypto.encryptGoal(key, shareId, goal) }), goal);
    assert.deepEqual(await crypto.decryptGoal(key, shareId, await ask('encryptGoal', { key, shareId, goal })), goal);
    for (const name of ['Ada', '👍'.repeat(70), { kind: 'person', name: 'Zoë 日本' }, { kind: 'agent', name: 'Max 2', providerHandle: 'codex' }]) {
      const [theirs, ours] = [await crypto.encryptName(key, shareId, memberId, name as string), await ask('encryptName', { key, shareId, memberId, name })];
      const shown = await crypto.decryptMember(key, shareId, memberId, theirs);
      assert.deepEqual(await ask('decryptMember', { key, shareId, memberId, payload: theirs }), shown);
      assert.deepEqual(await crypto.decryptMember(key, shareId, memberId, ours), shown);
      assert.equal(await crypto.decryptName(key, shareId, memberId, ours), (shown as Json).name);
      assert.equal(ours.data.length, theirs.data.length);
    }
    const auth = await crypto.deriveRoomAuth(key, shareId);
    assert.deepEqual(await ask('auth', { key, shareId }), { auth, verifier: await crypto.roomVerifier(auth) });
    const relay = pick(['https://relay.example.com', 'http://localhost:8787/a', 'https://relay.goaal.app']);
    const standard = 'https://relay.goaal.app';
    const [code, link] = [crypto.makeCode({ relay, shareId, key }, standard), crypto.makeLink(relay, shareId, key)];
    for (const text of [code, link]) assert.deepEqual(await ask('invite', { code: text, default: standard }), { relay, shareId, key, code, link });
    assert.deepEqual(crypto.parseInvite(code, standard), { relay, shareId, key });
  }
  await program.close();
  console.log('ok - every kind of message can be read by the other version');
}

const refused = async (action: Promise<unknown>, message: RegExp): Promise<void> => { await assert.rejects(action, (error: Error) => { assert.match(error.message, message); return true; }); };
const OFFLINE = /cannot be reached|fetch failed/;

async function together(kinds: [Kind, Kind, Kind], relayKinds: ('rust' | 'typescript')[]): Promise<Json[]> {
  const relay = new Relay();
  ends.push(() => relay.stop());
  await relay.start(relayKinds[0]);
  const [ada, ben, cy] = [new Computer('Ada', kinds[0]), new Computer('Ben', kinds[1]), new Computer('Cy', kinds[2])];
  const goal = newGoal('Launch together');
  await ada.edit(workspace => workspace.tabs.push(goal, newGoal('Private')));
  await ben.edit(workspace => workspace.tabs.push(newGoal('Of Ben')));
  const { code } = await ada.ask('share', { tabId: goal.id, relay: relay.url });
  assert.deepEqual(crypto.parseCode(code).relay, relay.url);
  const joined = await ben.ask('join', { code, profile: { kind: 'agent', name: 'Max', providerHandle: 'codex' } });
  const third = await cy.ask('join', { code });
  const members = [{ computer: ada, tabId: goal.id }, { computer: ben, tabId: joined.tabId }, { computer: cy, tabId: third.tabId }];
  const settle = async (about: string): Promise<void> => {
    // Two that save at once merge at the next sync.
    for (let turn = 0; turn < 3; turn++) for (const { computer } of members) await computer.sync();
    await sameGoal(members, about);
  };
  await settle('after joining');
  const layout = [ada, ben].map(computer => computer.shares().shares[0]).map(share => ({ keys: Object.keys(share) }));

  for (let round = 0; round < rounds; round++) {
    // Some do not sync this time: they are offline, and find more changes later.
    for (const { computer, tabId } of members) {
      if (random() < 0.8) await computer.edit(workspace => editGoal(workspace.tabs.find((tab: Json) => tab.id === tabId).tree, computer.name));
      if (random() < 0.5) await computer.sync();
    }
    // Truly at once.
    if (random() < 0.3) await Promise.all(members.map(({ computer }) => computer.syncAtOnce()));
    if (round % 5 === 4) await settle(`round ${round}`);
  }
  await settle('after all rounds');
  assert.equal((await ada.ask('read')).workspace.tabs.length, 2);

  // The relay goes away, everyone edits, and it comes back, as the other version when both are used.
  await relay.stop();
  for (const { computer, tabId } of members) {
    await computer.edit(workspace => workspace.tabs.find((tab: Json) => tab.id === tabId).tree.children.push(newTask(`Offline ${computer.name}`)));
    await computer.ask('sync');
    assert.match(computer.shares().shares[0].error, OFFLINE);
  }
  await relay.start(relayKinds.at(-1)!);
  await settle('after the relay came back');
  const titles = nodesOf(await cy.goal(third.tabId)).map(({ node }) => node.title);
  for (const { computer } of members) assert.ok(titles.includes(`Offline ${computer.name}`));

  const profile = { kind: 'person', name: 'Zoë 👍' };
  await cy.ask('updateProfile', { tabId: third.tabId, profile });
  const list = await ada.ask('members', { tabId: goal.id });
  assert.equal(list.joined, 2);
  assert.deepEqual(list.members.map(({ joinedAt: _at, memberId: _id, ...member }: Json) => member), [{ online: true, kind: 'agent', name: 'Max', providerHandle: 'codex' }, { online: true, ...profile }]);
  assert.deepEqual((await ada.ask('status')).shares[0].members, { joined: 2, online: 2 });
  await refused(ben.ask('members', { tabId: joined.tabId }), /Only the person who shared/);
  await refused(ben.ask('stop', { tabId: joined.tabId }), /Use leave instead/);
  await refused(ada.ask('leave', { tabId: goal.id }), /Use stop/);

  // Ben is removed, and can't come back with his old ID. A new key shuts out the old code.
  await ada.ask('remove', { tabId: goal.id, memberId: ben.shares().shares[0].memberId });
  await ben.edit(workspace => { workspace.tabs.find((tab: Json) => tab.id === joined.tabId).tree.title = 'Ben after he was removed'; });
  await ben.ask('sync');
  assert.deepEqual(ben.shares().shares, []);
  assert.match(ben.shares().notices[0].reason, /removed you/);
  members.splice(1, 1);
  await settle('after removing Ben');
  assert.notEqual((await ada.goal(goal.id)).title, 'Ben after he was removed');
  await ada.ask('stop', { tabId: goal.id });
  await cy.ask('sync');
  assert.match(cy.shares().notices[0].reason, /stopped sharing/);
  const again = await ada.ask('share', { tabId: goal.id, relay: relay.url });
  assert.notEqual(again.code, code);
  await refused(ben.ask('join', { code }), /no longer works/);
  await refused(cy.ask('join', { code: again.code }), /already have this goal/);
  await cy.edit(workspace => workspace.tabs.splice(workspace.tabs.findIndex((tab: Json) => tab.id === third.tabId), 1, newGoal('Another')));
  const back = await cy.ask('join', { code: again.code, profile });
  members[1].tabId = back.tabId;
  await settle('with the new key');

  await cy.ask('leave', { tabId: back.tabId });
  assert.equal(cy.shares().past.length, 2);
  await cy.edit(workspace => workspace.tabs.splice(workspace.tabs.findIndex((tab: Json) => tab.id === back.tabId), 1));
  members[1].tabId = (await cy.ask('join', { code: again.code })).tabId;
  assert.equal(cy.shares().shares[0].pastIds.length, 1, 'joining again remembers the old ID');
  await settle('after leaving and joining again');
  // Deleting the goal stops sharing for everyone.
  await ada.edit(workspace => workspace.tabs.shift());
  await ada.ask('sync');
  await cy.ask('sync');
  assert.deepEqual([ada.shares().shares, cy.shares().shares], [[], []]);
  await ada.ask('dismissNotices');
  await cy.ask('dismissNotices');
  assert.deepEqual(cy.shares().notices, []);
  if (process.platform !== 'win32') assert.equal(statSync(join(ada.directory, 'shares.json')).mode & 0o777, 0o600);
  for (const { computer } of [...members, { computer: ben }]) await computer.close();
  await relay.stop();
  console.log(`ok - ${kinds.join(', ')} through ${[...new Set(relayKinds)].join(', then ')}`);
  return layout;
}

async function cloudflare(): Promise<void> {
  const worker = join(root, 'packages/relay');
  const wrangler = join(worker, 'node_modules/.bin/wrangler');
  if (process.env.GOAAL_WORKER_E2E !== '1' || !existsSync(wrangler)) return console.log('skipped - the Cloudflare relay (set GOAAL_WORKER_E2E=1, and install the packages of packages/relay)');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(wrangler, ['dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', folder('worker'), '--log-level', 'warn'], {
    cwd: worker, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_D1_WARNING: 'true' }, stdio: 'ignore',
  });
  const ended = once(child, 'exit');
  ends.push(async () => { child.kill('SIGTERM'); await ended; });
  const until = async (check: () => Promise<boolean>, about: string, ms = 10_000): Promise<number> => {
    const start = Date.now();
    while (!await check().catch(() => false)) { assert.ok(Date.now() - start < ms, about); await new Promise(done => setTimeout(done, 25)); }
    return Date.now() - start;
  };
  await until(async () => (await (await fetch(`${url}/v2/status`)).json() as Json).data.sockets, 'wrangler dev starts', 60_000);
  for (const kinds of [['rust', 'typescript'], ['typescript', 'rust'], ['rust', 'rust']] as [Kind, Kind][]) {
    const [ada, ben] = [new Computer('Ada', kinds[0]), new Computer('Ben', kinds[1])];
    const goal = newGoal('Live together');
    await ada.edit(workspace => workspace.tabs.push(goal));
    const { code } = await ada.ask('share', { tabId: goal.id, relay: url });
    const { tabId } = await ben.ask('join', { code });
    for (const computer of [ada, ben]) await computer.ask('watch');
    await until(async () => (await ada.ask('openSockets')).length === 1 && (await ben.ask('openSockets')).length === 1, 'both open a socket');
    for (const [from, to, fromTab, toTab] of [[ada, ben, goal.id, tabId], [ben, ada, tabId, goal.id]] as const) {
      await from.edit(workspace => workspace.tabs[0].tree.children.push(newTask(`From ${from.name}`)));
      assert.ok((await from.goal(fromTab)).children.length);
      await from.ask('localChange');
      const took = await until(async () => (await to.goal(toTab)).children.some((task: Json) => task.title === `From ${from.name}`), `${to.name} gets the change over the socket`, 2500);
      console.log(`     ${from.kind} to ${to.kind}: ${took} ms`);
    }
    const [member] = (await ada.ask('members', { tabId: goal.id })).members;
    await ada.ask('remove', { tabId: goal.id, memberId: member.memberId });
    await until(async () => ben.shares().shares.length === 0, 'Ben hears at once that he was removed', 2500);
    assert.match(ben.shares().notices[0].reason, /removed you/);
    await ada.ask('stop', { tabId: goal.id });
    await until(async () => (await ada.ask('openSockets')).length === 0, 'the socket closes');
    for (const computer of [ada, ben]) { await computer.ask('unwatch'); await computer.close(); }
    console.log(`ok - ${kinds.join(' and ')} through the Cloudflare relay, with sockets`);
  }
}

// A Rust member keeps the chats of the others on the relay, while it can't show them.
async function chats(): Promise<void> {
  const relay = new Relay();
  ends.push(() => relay.stop());
  await relay.start('rust');
  const [ada, ben] = [new Computer('Ada', 'typescript'), new Computer('Ben', 'rust')];
  const goal = newGoal('With chats');
  await ada.edit(workspace => workspace.tabs.push(goal));
  const { createChatRepository } = await import('../packages/core/src/models/chat-repository.ts');
  const { callChatTool } = await import('../packages/core/src/tools/chat-tools.ts');
  await callChatTool(createChatRepository(ada.directory), 'goaal_chat_create_thread', { taskId: goal.tree.children[0].id, userId: 'user', request: 'Plan it', acceptanceCriteria: ['Planned'], constraints: [] } as Json);
  const { code, chats: on } = await ada.ask('share', { tabId: goal.id, relay: relay.url, chats: true });
  assert.equal(on, true);
  const joined = await ben.ask('join', { code });
  const onRelay = async (): Promise<Json> => {
    const { shareId, key, memberId } = ada.shares().shares[0];
    const response = await fetch(`${relay.url}/v2/share/read`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${await crypto.deriveRoomAuth(key, shareId)}` }, body: JSON.stringify({ shareId, memberId, knownVersion: 0 }) });
    return await crypto.decryptGoal(key, shareId, (await response.json() as Json).data.payload) as Json;
  };
  const before = (await onRelay()).chats;
  assert.equal(before.list.length, 1);
  for (let round = 0; round < 3; round++) {
    await ben.edit(workspace => workspace.tabs.find((tab: Json) => tab.id === joined.tabId).tree.children.push(newTask(`Ben ${round}`)));
    if (round === 1) await ada.edit(workspace => workspace.tabs[0].tree.children.push(newTask('Ada')));
    await ben.ask('sync');
    await ada.sync();
    assert.deepEqual((await onRelay()).chats.list, before.list, 'the chats are still on the relay');
  }
  assert.equal(ben.shares().shares[0].error, undefined);
  // Posts go both ways, and each side can answer the other.
  const taskId = goal.tree.children[0].id;
  const posts = async (computer: Computer): Promise<string[]> =>
    (await createChatRepository(computer.directory).readGoal(computer === ada ? goal.id : joined.tabId)).flatMap(thread => thread.messages.map(message => message.body)).sort();
  const post = (computer: Computer, body: string): Promise<unknown> =>
    callChatTool(createChatRepository(computer.directory), 'goaal_chat_append_message', { taskId, authorKind: 'user', authorId: 'user', type: 'progress', body, clientRequestId: body } as Json);
  for (let round = 0; round < 4; round++) {
    await post(ada, `Ada ${round}`);
    await post(ben, `Ben ${round}`);
    for (const computer of [ben, ada, ben]) await computer.ask('sync');
    assert.deepEqual(await posts(ben), await posts(ada), 'both have every post');
  }
  assert.equal((await posts(ada)).length, 9);
  await ada.ask('setChats', { tabId: goal.id, on: false });
  await ben.ask('sync');
  assert.equal(ben.shares().shares[0].error, undefined);
  assert.equal((await ben.ask('status')).shares[0].chats, false);
  for (const computer of [ada, ben]) await computer.close();
  await relay.stop();
  console.log('ok - chats go both ways between the two versions');
}

try {
  await messages();
  const [ours] = [await together(['rust', 'rust', 'rust'], ['rust'])];
  const theirs = await together(['typescript', 'typescript', 'typescript'], ['typescript']);
  assert.deepEqual(ours, theirs, 'shares.json has the same fields in the same order');
  await together(['rust', 'typescript', 'rust'], ['typescript']);
  await together(['typescript', 'rust', 'typescript'], ['rust']);
  await together(['both', 'both', 'both'], ['typescript', 'rust']);
  await together(['rust', 'typescript', 'both'], ['rust', 'typescript']);
  await chats();
  await cloudflare();
  console.log('The two versions share goals as one.');
} finally {
  for (const end of ends.reverse()) await end();
  for (const path of folders) rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
