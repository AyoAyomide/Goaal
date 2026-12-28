#!/usr/bin/env node
// Lets the TypeScript and the Rust version move the same old data folders into the database, and stops
// at the first difference: in an answer, a row, or a file that is left. First folders that real versions
// of Goaal made, then the same with damage, as after a crash, a full disk or an edit by hand.
//
//   cargo build --release -p goaal-tools --example chats
//   node scripts/compare-move.ts [folder with 1.0, 1.2, 1.4 and 1.5=recordings/data] [damaged folders=200] [seed=1]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createChatRepository } from '../packages/server/src/models/chat-repository.ts';
import { callChatTool } from '../packages/server/src/tools/chat-tools.ts';

type Json = Record<string, any>;
const [data = 'recordings/data', damages = '200', seed = '1'] = process.argv.slice(2);
const RUST = process.env.GOAAL_COMPARE_RUST ?? fileURLToPath(new URL(`../target/release/examples/chats${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

let state = Number(seed);
const random = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];

function files(folder: string): string[] {
  return readdirSync(folder).sort().flatMap(name => {
    const path = join(folder, name);
    const info = lstatSync(path);
    return info.isDirectory() ? [`${path}/`, ...files(path)] : [path];
  });
}

const zipped = (goal: unknown): Buffer => gzipSync(typeof goal === 'string' ? goal : JSON.stringify(goal));
const damage: Record<string, (folder: string) => void> = {
  'a byte changed': folder => { const file = one(folder); if (!file) return; const bytes = readFileSync(file); if (bytes.length) bytes[below(bytes.length)] = below(256); writeFileSync(file, bytes); },
  'the end is gone': folder => { const file = one(folder); if (!file) return; const bytes = readFileSync(file); writeFileSync(file, bytes.subarray(0, below(bytes.length))); },
  'a line is gone': folder => { const file = one(folder, /messages\.jsonl$/); if (!file) return; const lines = readFileSync(file, 'utf8').split('\n'); lines.splice(below(lines.length), 1); writeFileSync(file, lines.join('\n')); },
  'a line twice': folder => { const file = one(folder, /messages\.jsonl$/); if (!file) return; const lines = readFileSync(file, 'utf8').split('\n'); lines.splice(below(lines.length), 0, pick(lines)); writeFileSync(file, lines.join('\n')); },
  'an empty file': folder => { const file = one(folder); if (file) writeFileSync(file, ''); },
  'a file is gone': folder => { const file = one(folder); if (file) rmSync(file); },
  'a field changed': folder => {
    const file = one(folder, /(task-status|team|chats|shared-chats|index)\.json$/);
    if (!file) return;
    let saved: Json;
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
    const places: [Json, string][] = [];
    const walk = (value: unknown): void => { if (value && typeof value === 'object') for (const name of Object.keys(value)) { places.push([value as Json, name]); walk((value as Json)[name]); } };
    walk(saved);
    if (!places.length) return;
    const [value, name] = pick(places);
    if (random() < 0.3) delete value[name];
    else value[random() < 0.2 ? 'extra' : name] = pick<unknown>([null, 5, -1, '', 'text', [], {}, true, '2026-01-01T00:00:00Z', ['x'], value[name], '../../evil']);
    writeFileSync(file, JSON.stringify(saved));
  },
  'no list of versions': folder => { const file = one(folder, /index\.json$/); if (file) rmSync(file); },
  'other versions': folder => {
    const at = one(folder, /index\.json$/);
    if (!at) return;
    const tree = { id: 'n', title: 'Old' };
    const odd: [string, Buffer][] = [
      ['plain', zipped({ format: 'goaal-goal', version: 1, tab: { id: 't', tree } })], ['title', zipped({ tree: { ...tree, title: 5 } })], ['none', zipped('null')], ['text', zipped('hello')], ['no-zip', Buffer.from('{}')],
      ['list', zipped({ tree: { ...tree, children: 'x' } })], ['good', zipped({ tree })], ['bad name!', zipped({ tree })],
    ];
    for (const [name, bytes] of odd) writeFileSync(join(dirname(at), `${name}.json.gz`), bytes);
  },
  'damaged team': folder => { const goal = goalFolder(folder); if (goal) writeFileSync(join(goal, 'team.json'), pick(['{', '{}', 'null', '[]'])); },
  'damaged sharing': folder => { const goal = goalFolder(folder); if (goal) writeFileSync(join(goal, 'shared-chats.json'), pick(['{', '{}', 'null', '{"format":"goaal-shared-chats","version":1,"goalId":"x","revision":3,"members":[{"id":"m1","name":"Bo"}],"tasks":[]}'])); },
  'left over files': folder => {
    writeFileSync(join(folder, 'goaal.123.tmp'), 'x'); mkdirSync(join(folder, 'locks'), { recursive: true }); writeFileSync(join(folder, 'mine.txt'), 'mine');
    symlinkSync('mine.txt', join(folder, 'link'));
    const goal = goalFolder(folder); if (goal) { writeFileSync(join(goal, 'notes.txt'), 'my own'); writeFileSync(join(goal, 'x.tmp'), 'x'); }
    mkdirSync(join(folder, 'goals', 'bad name!'), { recursive: true }); mkdirSync(join(folder, 'goals', 'empty_goal'), { recursive: true });
  },
  'a goal of nobody': folder => {
    const goal = goalFolder(folder);
    if (!goal) return;
    cpSync(goal, join(folder, 'goals', 'tab_nobody'), { recursive: true });
    if (random() < 0.5) mkdirSync(join(folder, 'deleted', 'tab_nobody'), { recursive: true });
  },
  'a file where a folder was': folder => { const goal = goalFolder(folder); if (goal && existsSync(join(goal, 'versions'))) { rmSync(join(goal, 'versions'), { recursive: true }); writeFileSync(join(goal, 'versions'), 'x'); } },
  'a folder where a file was': folder => { const goal = goalFolder(folder); if (goal) { const name = pick(['team.json', 'messages.jsonl', 'task-status.json']); rmSync(join(goal, name), { force: true, recursive: true }); mkdirSync(join(goal, name)); } },
};
function one(folder: string, kind = /(messages\.jsonl|task-status\.json|team\.json|chats\.json|index\.json|\.json\.gz)$/): string | undefined {
  const found = files(folder).filter(path => kind.test(path) && !path.includes('/backups/'));
  return found.length ? pick(found) : undefined;
}
const goalFolder = (folder: string): string | undefined => {
  const found = ['goals', 'deleted'].flatMap(parent => existsSync(join(folder, parent)) ? readdirSync(join(folder, parent), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(folder, parent, entry.name)) : []);
  return found.length ? pick(found) : undefined;
};

const clean = (text: string, folder: string): string => text.replaceAll(folder, '<folder>')
  // JSON that can't be read, and what the computer says about files, is told in other words.
  .replace(/(Could not read [^:]*?): (?!\[).*?\. ((?:The file was|Nothing was))/g, '$1: <reason>. $2')
  .replace(/EISDIR: illegal operation on a directory, \w+|Is a directory \(os error 21\)|ENOTDIR: not a directory, \w+(?: '[^']*')?|Not a directory \(os error 20\)/g, '<system>')
  .replace(/before-database-\d{4}-\d\d-\d\dT[\d-]+Z/g, 'before-database-<now>').replace(/(tab_\w+)-\d{13}/g, '$1-<now>').replace(/-\d{4}-\d\d-\d\dT[\d-]+Z/g, '-<now>');

// Every row, and every file with what is in it.
function dump(folder: string): string[] {
  const found: string[] = [];
  const file = join(folder, 'goaal.db');
  if (existsSync(file)) {
    const database = new DatabaseSync(file);
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
    for (const { name } of tables) {
      for (const row of database.prepare(`SELECT * FROM ${name}${name === 'versions' ? ' ORDER BY goal_id, number' : ''}`).all() as Json[]) {
        if (name === 'goals') delete row.saved_at;
        if (name === 'versions') row.goal = createHash('sha256').update(row.goal).digest('hex');
        found.push(`${name} ${JSON.stringify(row)}`);
      }
    }
    database.close();
  }
  for (const path of files(folder)) {
    const name = relative(folder, path);
    if (/^goaal\.db|^locks|\.lock$/.test(name)) continue;
    const info = lstatSync(path);
    const content = info.isDirectory() ? '' : info.isSymbolicLink() ? readlinkSync(path) : /\.db$/.test(name) ? 'database' : createHash('sha256').update(readFileSync(path)).digest('hex');
    found.push(`file ${name} ${content} ${name.startsWith('backups') && info.isFile() && !/\.db$|\.json$/.test(name) ? `${Math.round(info.mtimeMs / 1000)}` : ''} ${(info.mode & 0o777).toString(8)}`);
  }
  return found.map(line => clean(line, folder));
}

const settle = async (work: () => Promise<unknown>): Promise<Json> => work().then(value => ({ value: value ?? null }), (error: Error) => ({ error: error.message }));
async function typescript(folder: string, goals: string[]): Promise<string[]> {
  const chats = createChatRepository(folder, { now: () => NOW });
  const answers = [
    await settle(async () => (await chats.workspace.read()).workspace),
    ...await goals.reduce(async (before, goalId) => [...await before, await settle(async () => ({ threads: await chats.readGoal(goalId), team: await chats.readGoalTeam(goalId), shared: await chats.readGoalShared(goalId), saves: await chats.readSaves(goalId) }))], Promise.resolve([] as Json[])),
    await settle(() => callChatTool(chats, 'goaal_chat_list_threads', {})),
  ];
  chats.workspace.close();
  return answers.map(answer => clean(JSON.stringify(answer), folder));
}
const NOW = Date.parse('2027-01-01T00:00:00Z');
function rust(folder: string, goals: string[]): string[] {
  const requests = [{ do: 'goals', now: NOW }, ...goals.map(goalId => ({ do: 'readGoal', goalId })), { do: 'chat', name: 'goaal_chat_list_threads', input: {} }];
  const result = spawnSync(RUST, [folder], { input: requests.map(request => `${JSON.stringify(request)}\n`).join(''), encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(`Rust stopped: ${result.stderr}`);
  return result.stdout.split('\n').filter(Boolean).map(answer => clean(answer, folder));
}

const root = mkdtempSync(join(tmpdir(), 'goaal-move-'));
let current = '';
try {
  let refused = 0;
  let opened = 0;
  const compare = async (source: string, about: string): Promise<string> => {
    current = about;
    const [one, two] = ['typescript', 'rust-rust-'].map(name => {
      const folder = join(root, name);
      rmSync(folder, { recursive: true, force: true });
      cpSync(source, folder, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      // Whole seconds, because a copy is not exact to the millisecond.
      files(folder).forEach((path, index) => { if (!path.endsWith('/') && lstatSync(path).isFile()) utimesSync(path, 1_700_000_000 + index * 60, 1_700_000_000 + index * 60); });
      return folder;
    });
    const goals = [...new Set(['goals', 'deleted'].flatMap(parent => existsSync(join(source, parent)) ? readdirSync(join(source, parent)).map(name => basename(name, '.json')) : []))].sort();
    // Twice: what could not be moved is tried again at the next start.
    for (const start of [1, 2]) {
      const [expected, actual] = [await typescript(one, goals), rust(two, goals)];
      if (start === 1) refused += Number(expected.some(answer => answer.startsWith('{"error"')));
      // A damaged date of an earlier version: 1.5.0 then opens no goals at all. Rust takes the date of the file.
      if (expected.some(answer => answer.includes('cannot be bound to SQLite parameter')) && !actual.some(answer => answer.startsWith('{"error"'))) {
        opened++;
        return two;
      }
      expected.push(...dump(one));
      actual.push(...dump(two));
      const at = Array.from({ length: Math.max(expected.length, actual.length) }).findIndex((_, index) => expected[index] !== actual[index]);
      if (at >= 0) {
        const [left, right] = [actual[at] ?? 'nothing', expected[at] ?? 'nothing'];
        let place = 0;
        while (left[place] === right[place]) place++;
        throw new Error(`Start ${start}\n  Rust:       ${left.slice(Math.max(0, place - 200), place + 300)}\n  TypeScript: ${right.slice(Math.max(0, place - 200), place + 300)}`);
      }
    }
    return two;
  };
  const versions = readdirSync(data).filter(name => existsSync(join(data, name, 'workspace.json'))).sort();
  for (const version of versions) {
    const moved = await compare(join(data, version), version);
    const database = new DatabaseSync(join(moved, 'goaal.db'));
    const count = (table: string): number => (database.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
    console.log(`ok - ${version}: ${['goals', 'nodes', 'work', 'messages', 'versions'].map(table => { try { return `${count(table)} ${table}`; } catch { return ''; } }).filter(Boolean).join(', ')}`);
    database.close();
  }
  refused = 0;
  const counts: Record<string, number> = {};
  for (let round = 0; round < Number(damages); round++) {
    const source = join(root, 'source');
    rmSync(source, { recursive: true, force: true });
    const version = pick(versions.filter(name => name !== '1.5'));
    cpSync(join(data, version), source, { recursive: true, preserveTimestamps: true });
    const kinds = [...new Set(Array.from({ length: 1 + below(3) }, () => pick(Object.keys(damage))))];
    for (const kind of kinds) { damage[kind](source); counts[kind] = (counts[kind] ?? 0) + 1; }
    await compare(source, `round ${round}, ${version} with ${kinds.join(', ')}`);
  }
  console.log(`ok - ${damages} damaged folders, ${refused} with an error in an answer, ${opened} that only Rust opens:`, JSON.stringify(counts));

  // A move that stopped half-way: some goals are in the database, and their files are still there.
  for (const version of versions.filter(name => name !== '1.5' && name !== '1.0')) {
    const half = join(root, 'half');
    rmSync(half, { recursive: true, force: true });
    cpSync(join(data, version), half, { recursive: true, preserveTimestamps: true });
    await typescript(half, []);
    for (const parent of ['goals', 'deleted']) if (existsSync(join(data, version, parent))) cpSync(join(data, version, parent), join(half, parent), { recursive: true });
    const database = new DatabaseSync(join(half, 'goaal.db'));
    database.exec('UPDATE workspace SET files_moved = 0');
    database.close();
    rmSync(join(half, 'backups'), { recursive: true, force: true });
    await compare(half, `${version}, half moved`);
  }
  console.log('ok - moves that stopped half-way');
  rmSync(root, { recursive: true, force: true });
} catch (error) {
  console.error(`Seed ${seed}, ${current}. The folders are in ${root}`);
  console.error((error as Error).stack!.slice(0, 5000));
  process.exitCode = 1;
}
