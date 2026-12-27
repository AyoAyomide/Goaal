#!/usr/bin/env node
// Makes a data folder with one real version of Goaal, old or new. The folders in recordings/data
// were made with it once. They are not made again: they show what is on people's computers.
//
//   git archive v1.0.0 | tar -x -C /tmp/goaal-1.0 && ln -s "$PWD/node_modules" /tmp/goaal-1.0/node_modules
//   node scripts/record/make-data.ts /tmp/goaal-1.0/cli/bin/goaal.ts recordings/data/1.0
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Json } from './scenario.ts';

const [program, folder] = process.argv.slice(2).map(path => resolve(path));
if (!program || !folder) throw new Error('Pass the goaal program and the folder to make.');
if (existsSync(folder)) throw new Error(`${folder} is there already.`);
const home = mkdtempSync(join(tmpdir(), 'goaal-data-'));
mkdirSync(folder, { recursive: true });

const env = { HOME: home, PATH: '/usr/bin:/bin', GOAAL_DATA_DIR: folder, GOAAL_CACHE_DIR: join(home, 'cache'), GOAAL_APP_SERVER: '0', GOAAL_RELAY_URL: 'http://127.0.0.1:9' };
function run(...args: string[]): Json {
  const [file, first] = program.endsWith('.ts') ? [process.execPath, [program]] : [program, []];
  const result = spawnSync(file, [...first, ...args], { env, encoding: 'utf8', timeout: 60_000 });
  if (result.status !== 0) throw new Error(`goaal ${args.join(' ')}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}
const file = (name: string, content: string | Uint8Array): string => { const path = join(home, name); writeFileSync(path, content); return path; };
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ODD = 'Pack — “boxes” & <b>tape</b> 🏠👩‍👩‍👧 \u202Eright to left\u202C é e\u0301 日本語 \\ "quoted"';

// Goaal 1.0 counts one revision for all chats, and wants it for every change.
const listed = (): Json => run('chat', 'list');
const isFirst = listed().revision !== undefined;
const revision = (task: string): string => String(isFirst ? listed().revision : run('chat', 'show', task).thread.revision);
const post = (task: string): string[] => isFirst ? ['--revision', revision(task)] : [];

const home1 = run('goal', 'create', 'Move to a new home');
const add = (...args: string[]): string => run('task', 'add', ...args, '--tab', home1.tabId).added.id;
const place = add('Find a place');
const agents = add('Call three agents', '--parent', place, '--done');
const pack = add(ODD);
run('task', 'note', 'set', place, `Near work.\n- [x] List areas\n- [ ] Visit two\n\n${ODD}`, '--tab', home1.tabId);
run('task', 'collapse', place, '--tab', home1.tabId);
run('deadline', 'set', '2027-03-01T17:00:00Z', '--tab', home1.tabId);
run('attachment', 'add', pack, file('pixel.png', PIXEL));
run('attachment', 'add', pack, file('plan.md', `# Plan\r\n\n${ODD}\n`));
run('goal', 'rename', 'Move to a new home in May', '--tab', home1.tabId);
run('goal', 'create', 'Learn Spanish', '--template', 'skill');

run('chat', 'create', place, ...post(place), '--request', 'Find a place near work', '--accept', 'Two visits booked', '--constraint', 'Under 1000');
const claimed = run('chat', 'start', place, '--revision', revision(place), ...(isFirst ? ['--agent', 'claude-788062739045'] : ['--provider', 'claude', '--name', 'max']));
const agent = claimed.thread.lease.agentId;
const own = (): string[] => ['--revision', revision(place), '--agent', agent, '--lease', claimed.thread.lease.id];
run('chat', 'send', place, ...(isFirst ? own() : ['--agent', agent]), '--text', `Found four places. ${ODD}`);
const draft = run('chat', 'show', place).checkpointDraft;
run('chat', 'handoff', place, ...own(), '--file', file('handoff.json', JSON.stringify({ ...draft, summary: 'Found four places', completedSteps: ['Listed areas'], nextStep: 'Book two visits' })));
run('chat', 'create', agents, ...post(agents), '--request', 'Call them', '--accept', 'Called');
run('chat', 'pause', agents, '--revision', revision(agents), '--reason', 'Not today');

const gone = run('goal', 'create', 'A deleted goal');
run('chat', 'create', gone.rootId, ...post(place), '--request', 'This goal goes away', '--accept', 'Gone');
run('goal', 'close', gone.tabId);

// Only in newer versions.
const can = (...args: string[]): boolean => { try { run(...args); return true; } catch { return false; } };
can('task', 'assign', pack, '--person', 'Kim');
can('task', 'assign', agents, '--agent', 'claude:max');
can('task', 'rule', 'add', place, 'Ask before you sign', 'Stay under 1000');
can('goal', 'review', home1.tabId, '--on');
can('chat', 'skills', agent, '--skills', 'code,vision');
if (can('task', 'start', pack, '--provider', 'codex', '--name', 'neon')) can('task', 'pause', pack, '--reason', 'Later');

// Nothing of the computer it was made on, and one file for the database.
rmSync(join(folder, 'backups'), { recursive: true, force: true });
rmSync(join(folder, 'locks'), { recursive: true, force: true });
const database = join(folder, 'goaal.db');
if (existsSync(database)) {
  const open = new DatabaseSync(database);
  open.exec(`UPDATE work SET context = replace(context, '${folder}', '/home/tester/.goaal')`);
  open.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE; VACUUM');
  open.close();
}
for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.jsonl?$/.test(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll(folder, '/home/tester/.goaal'));
}
rmSync(home, { recursive: true, force: true });
console.log(`Made ${folder}`);
