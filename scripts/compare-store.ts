#!/usr/bin/env node
// Gives the same work to the TypeScript and the Rust storage, each with its own folder, and stops at
// the first difference: in an answer, in what the other version reads from the folder, or in a row of
// the database. Then both write to one folder at once, and some are killed half-way.
//
//   cargo build --release -p goaal-store --example store
//   node scripts/compare-store.ts [rounds=300] [seed=1] [seconds of writing at once=20]
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createWorkspaceRepository } from '../packages/server/src/models/workspace-repository.ts';

type Json = Record<string, any>;
// readline also ends a line at U+2028, which JSON may hold.
async function* lines(input: AsyncIterable<Buffer>): AsyncGenerator<string> {
  let parts: Buffer[] = [];
  for await (let chunk of input) {
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10)) {
      yield Buffer.concat([...parts, chunk.subarray(0, end)]).toString('utf8');
      parts = [];
      chunk = chunk.subarray(end + 1);
    }
    parts.push(chunk);
  }
}
const [rounds = 300, seed = 1, seconds = 20] = process.argv.slice(2).map(Number);
const RUST = fileURLToPath(new URL(`../target/release/examples/store${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

// The same requests as packages/cli/store/examples/store.rs.
async function typescript(store: ReturnType<typeof createWorkspaceRepository>, request: Json): Promise<unknown> {
  switch (request.do) {
    case 'read': return store.read();
    case 'swap': {
      const { conflict, saved } = await store.compareAndSwap(request.revision, request.workspace, request.changes);
      return { conflict, ...saved };
    }
    case 'add': return store.update(ws => { (ws.tabs[0].tree.children ??= []).push({ id: request.id, title: request.title }); }).then(() => null);
    case 'history': return store.goalHistory(request.id, request.version);
    case 'restore': return store.restoreGoal(request.id, request.version, request.revision);
    case 'share': return store.enableSharedIds(request.id).then(() => null);
    case 'inline': return store.attachments.inlineWorkspace((await store.read()).workspace!);
  }
}

if (process.env.GOAAL_COMPARE_WRITER) {
  // This file again, as one of the processes that write at once.
  const store = createWorkspaceRepository(process.env.GOAAL_COMPARE_WRITER);
  for await (const line of lines(process.stdin)) {
    const reply = await typescript(store, JSON.parse(line)).then(value => ({ value }), (error: Error) => ({ error: error.message }));
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
  process.exit();
}

class Driver {
  readonly child: ChildProcess;
  private readonly waiting: ((line: string) => void)[] = [];
  constructor(command: string, args: string[], env: Record<string, string> = {}) {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
    this.child = child;
    this.child.setMaxListeners(0);
    this.child.stdin!.on('error', () => {});
    void (async () => { for await (const line of lines(child.stdout!)) this.waiting.shift()?.(line); })().catch(() => {});
  }
  ask(request: Json): Promise<Json> {
    return new Promise((resolve, reject) => {
      this.waiting.push(line => resolve(JSON.parse(line)));
      this.child.once('exit', () => reject(new Error('The program ended.')));
      this.child.stdin!.write(`${JSON.stringify(request)}\n`);
    });
  }
}
// assert.equal prints all of a long text.
function same(actual: string, expected: string, about: string): void {
  if (actual === expected) return;
  const at = Array.from({ length: Math.max(actual.length, expected.length) }).findIndex((_, index) => actual[index] !== expected[index]);
  const near = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 200), at + 200));
  throw new Error(`${about}\n  Rust:       ${near(actual)}\n  TypeScript: ${near(expected)}`);
}
const rust = (folder: string) => new Driver(RUST, [folder]);
const node = (folder: string) => new Driver(process.execPath, [fileURLToPath(import.meta.url)], { GOAAL_COMPARE_WRITER: folder });

let state = seed;
const random = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];
let next = 0;
const newId = (kind: string): string => `${kind}_${seed}_${++next}`;

const TEXTS = ['Buy milk', '', 'half \ud83d emoji', '\udc00', 'nul\u0000l', '\ufeffmark', '\ufffeswap', '日本語 👩‍👩‍👧', '"quoted" \\ \n\t\u0001', '\u2028', 'x'.repeat(200)];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const AT = '2026-01-02T03:04:05.678Z';
const textFile = (content: string): Json => ({ id: newId('attachment'), name: 'note.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content, size: Buffer.byteLength(content), createdAt: AT });
const image = (): Json => ({ id: newId('attachment'), name: 'dot.png', kind: 'image', mime: 'image/png', language: null, encoding: 'base64', content: PNG, size: Buffer.from(PNG, 'base64').length, createdAt: AT });

const FIELDS: [string, () => unknown][] = [
  ['title', () => pick(TEXTS)], ['notes', () => pick([...TEXTS, '- [ ] one\n- [x] two', 'See [a](#gl_bcd1)'])], ['completed', () => random() < 0.5], ['collapsed', () => pick<unknown>([true, false, null, 'yes'])],
  ['deadline', () => pick<unknown>([null, '2026-05-06', 7, 'half \ud83d'])], ['assignee', () => pick(['person:user', 'agent:claude:max'])], ['review', () => pick(['waiting', 'sent-back'])],
  ['workers', () => [{ id: 'agent:claude:max', firstAt: AT, lastAt: AT }]], ['rules', () => [{ id: newId('rule'), text: 'Test it', by: 'person:user' }]],
  ['attachments', () => pick([[], [textFile('hello')], [textFile('\ufeffbom'), image()], [image()]])],
  ['number', () => pick<unknown>([1, 2.5, 'x', 99, 1e21, -0])], ['future', () => ({ b: 1, a: [null, { 10: 1, 9: 2 }], 5: 'five' })], ['7', () => 'numbered field'], ['\ud83d', () => 'half a name'], ['shortId', () => 'id_12'],
];
function shuffled(value: Json): Json {
  return Object.fromEntries(Object.entries(value).map(entry => [random(), entry] as const).sort((a, b) => a[0] - b[0]).map(item => item[1]));
}
function newNode(depth: number): Json {
  const made: Json = { id: newId('node'), title: pick(TEXTS) };
  for (const [name, value] of FIELDS) if (random() < 0.15) made[name] = value();
  if (depth > 0 && random() < 0.8) made.children = Array.from({ length: below(4) }, () => newNode(depth - 1));
  return random() < 0.3 ? shuffled(made) : made;
}
const newGoal = (): Json => ({ id: newId('tab'), tree: newNode(3) });

function edit(workspace: Json): Json {
  const nodes: { item: Json; parent?: Json }[] = [];
  const walk = (item: Json, parent?: Json): void => { nodes.push({ item, parent }); for (const child of item.children ?? []) walk(child, item); };
  for (const tab of workspace.tabs) walk(tab.tree);
  for (let count = 1 + below(3); count > 0; count--) {
    const { item, parent } = pick(nodes);
    const [name, value] = pick(FIELDS);
    const action = below(12);
    if (action < 5) item[name] = value();
    else if (action < 6) delete item[pick(['notes', 'deadline', 'code', 'shortId', 'completed', 'workers', 'attachments', 'lastNumber', 'number'])];
    else if (action < 8) (item.children ??= []).push(newNode(1));
    else if (action < 9 && parent) parent.children = parent.children.filter((child: Json) => child !== item);
    else if (action < 10) workspace.tabs.push(newGoal());
    else if (action < 11 && workspace.tabs.length > 1) workspace.tabs.splice(below(workspace.tabs.length), 1);
    else workspace.tabs.sort(() => random() - 0.5);
  }
  // Refused: a double ID, a title that is no text, an unknown review.
  if (random() < 0.05) pick(nodes).item[pick(['id', 'title', 'review'])] = pick<unknown>(['bad id!', 5, null]);
  return workspace;
}

// Every row, without what is random or a time.
function dump(folder: string): unknown {
  const file = join(folder, 'goaal.db');
  if (!existsSync(file)) return null;
  const database = new DatabaseSync(file);
  const tables = database.prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string; sql: string }[];
  const rows = tables.filter(({ sql }) => /^CREATE TABLE/.test(sql)).map(({ name }) => [name, (database.prepare(`SELECT * FROM ${name}`).all() as Json[]).map(row => {
    for (const key of ['saved_at', 'number']) if (name === 'versions' || (name === 'goals' && key === 'saved_at')) delete row[key];
    if (name === 'versions') { row.id = '-'; row.goal = gunzipSync(row.goal).toString(); }
    return JSON.stringify(row);
  }).sort()]);
  database.close();
  const files = (name: string): string[] => existsSync(join(folder, name)) ? readdirSync(join(folder, name)).sort() : [];
  const read = (path: string): string => createHash('sha256').update(readFileSync(join(folder, path))).digest('hex');
  return {
    tables, rows, marker: readFileSync(join(folder, 'workspace.json'), 'utf8'), images: files('attachments').filter(name => name.length === 64),
    deleted: files('deleted').map(id => [id, read(`deleted/${id}/goal.json`)]),
    backups: files('backups').map(name => name.endsWith('.db') ? name : `${name.replace(/\d{4}-.*Z/, '')} ${read(`backups/${name}`)}`).sort(),
  };
}

const root = mkdtempSync(join(tmpdir(), 'goaal-compare-'));
const drivers: Driver[] = [];
try {
  const folders = { ts: join(root, 'ts'), rust: join(root, 'rust') };
  let one = createWorkspaceRepository(folders.ts);
  let two = rust(folders.rust);
  drivers.push(two);
  const counts: Record<string, number> = {};
  let last: Json = { revision: 0, workspace: null };
  let older: Json[] = [];
  const both = async (request: Json): Promise<Json> => {
    const text = JSON.stringify(request);
    const expected = await typescript(one, JSON.parse(text)).then(value => ({ value: value ?? null }), (error: Error) => ({ error: error.message.replaceAll(folders.ts, folders.rust) }));
    const actual = await two.ask(JSON.parse(text));
    const clean = (value: unknown): string => JSON.stringify(value, (key, item) => key === 'savedAt' ? '-' : key === 'versions' ? item.map((version: Json) => ({ ...version, id: '-' })) : item);
    same(clean(actual), clean(expected), `Another answer to ${text.slice(0, 200)}`);
    const kind = `${request.do}${'error' in expected ? ' refused' : (expected.value as Json | null)?.conflict ? ' conflict' : ''}`;
    counts[kind] = (counts[kind] ?? 0) + 1;
    return expected;
  };
  for (let round = 0; round < rounds; round++) {
    const choice = below(20);
    const goals: Json[] = last.workspace?.tabs ?? [];
    if (!goals.length) await both({ do: 'swap', revision: 0, workspace: { tabs: [newGoal(), newGoal()] } });
    else if (choice < 11) {
      older = [...older.slice(-5), structuredClone(last)];
      const from = random() < 0.35 ? pick(older) : last;
      const workspace = edit(structuredClone(from.workspace));
      const changed = [...new Set([...workspace.tabs, ...from.workspace.tabs].map((tab: Json) => tab.id))].filter(id =>
        JSON.stringify(workspace.tabs.find((tab: Json) => tab.id === id)) !== JSON.stringify(from.workspace.tabs.find((tab: Json) => tab.id === id)));
      const order = JSON.stringify(workspace.tabs.map((tab: Json) => tab.id)) !== JSON.stringify(from.workspace.tabs.map((tab: Json) => tab.id));
      await both({ do: 'swap', revision: from.revision, workspace, ...(random() < 0.8 ? { changes: { goals: changed, order } } : {}) });
    } else if (choice < 13) await both({ do: 'add', id: newId('node'), title: pick(TEXTS) });
    else if (choice < 14) await both({ do: 'share', id: pick(goals).id });
    else if (choice < 15) await both({ do: 'inline' });
    else if (choice < 16) await both({ do: 'history', id: pick(goals).id });
    else if (choice < 18) {
      // Version IDs are random, so each side is asked for its own.
      const { id } = pick(goals);
      const [mine, theirs] = [await typescript(one, { do: 'history', id }) as Json, (await two.ask({ do: 'history', id })).value];
      if (mine.versions.length) {
        const place = below(mine.versions.length);
        const action = pick(['history', 'restore']);
        const answers = [await typescript(one, { do: action, id, version: mine.versions[place].id, revision: last.revision }).then(value => value as Json, (error: Error) => ({ error: error.message })), await two.ask({ do: action, id, version: theirs.versions[place].id, revision: last.revision }).then(reply => reply.value ?? reply)];
        for (const answer of answers) delete answer?.version;
        same(JSON.stringify(answers[1]) ?? '', JSON.stringify(answers[0]) ?? '', `Another ${action}`);
        counts[action] = (counts[action] ?? 0) + 1;
      }
    } else if (choice < 19 && round % 3 === 0) {
      // Each goes on with the folder of the other.
      one.close();
      two.child.kill();
      [folders.ts, folders.rust] = [folders.rust, folders.ts];
      one = createWorkspaceRepository(folders.ts);
      drivers.push(two = rust(folders.rust));
      counts.traded = (counts.traded ?? 0) + 1;
    }
    last = (await both({ do: 'read' })).value as Json;
    if (round % 10 === 0 || round === rounds - 1) assert.deepEqual(dump(folders.rust), dump(folders.ts), `The folders differ after round ${round}: ${root}`);
  }
  one.close();
  console.log(`ok - ${rounds} rounds with seed ${seed}:`, JSON.stringify(counts));

  const shared = join(root, 'shared');
  cpSync(folders.ts, shared, { recursive: true });
  const saved = new Set<string>();
  const end = Date.now() + seconds * 1000;
  let killed = 0;
  let waited = 0;
  await Promise.all(Array.from({ length: 6 }, async (_, index) => {
    while (Date.now() < end) {
      const writer = index % 2 ? rust(shared) : node(shared);
      drivers.push(writer);
      const stop = Date.now() + 500 + Math.random() * 3000;
      // The last of each kind is killed at any moment, also while it saves.
      const timer = index > 3 ? setTimeout(() => { killed++; writer.child.kill('SIGKILL'); }, stop - Date.now()) : undefined;
      try {
        while (Date.now() < Math.min(stop + (timer ? 1000 : 0), end)) {
          const id = `node_${randomUUID()}`;
          const reply = await writer.ask({ do: 'add', id, title: `from ${index}` });
          // A killed process keeps its lock for 10 seconds, and nobody waits much longer than that.
          if (reply.error === 'Lock file is already being held') { waited++; continue; }
          assert.equal(reply.error, undefined);
          saved.add(id);
        }
      } catch (error) { if (!timer || (error as Error).message !== 'The program ended.') throw error; }
      finally { clearTimeout(timer); writer.child.kill(); }
    }
  }));
  const [first, second] = [await typescript(createWorkspaceRepository(shared), { do: 'read' }), (await rust(shared).ask({ do: 'read' })).value];
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  const text = JSON.stringify(first);
  assert.deepEqual([...saved].filter(id => !text.includes(id)), [], 'Confirmed saves are gone.');
  console.log(`ok - ${saved.size} tasks saved by both versions at once, with ${killed} killed and ${waited} that waited too long: none is gone`);
  rmSync(root, { recursive: true, force: true });
} catch (error) {
  console.error(`Seed ${seed}. The folders are in ${root}`);
  console.error((error as Error).message.slice(0, 6000));
  process.exitCode = 1;
} finally { for (const driver of drivers) driver.child.kill(); }
process.exit();
