// Goals in SQLite: nothing is lost, a small edit writes little, and a failed save changes nothing.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import { openTables } from '../../src/models/sqlite/tables.ts';
import type { GoalIndex, GoalTables } from '../../src/models/sqlite/goal-tables.ts';
import type { GoalNode, Tab } from '../../src/shared/types.ts';

const exec = promisify(execFile);
const modulePath = fileURLToPath(new URL('../../src/models/sqlite/tables.ts', import.meta.url));

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-sqlite-'));
  const path = join(directory, 'goaal.db');
  const tables = openTables(path);
  t.after(async () => { tables.close(); await rm(directory, { recursive: true, force: true }); });
  return { path, tables };
}

const task = (id: string, more: object = {}): GoalNode => ({ id, title: `Task ${id}`, completed: false, children: [], deadline: null, ...more });
const goal = (id: string, children: GoalNode[]): Tab => ({ id, tree: task(`${id}-root`, { children }) });

// Saves `tabs` as the whole workspace, as the next revision.
function save(tables: GoalTables, tabs: Tab[], deleted: GoalIndex['deleted'] = {}): void {
  const { revision } = tables.read();
  tables.save(revision, { revision: revision + 1, orderChanged: 1, goals: tabs.map(({ id }) => ({ id, changed: revision + 1, created: 1, savedAt: 'now' })), deleted }, tabs);
}

test('a goal comes back exactly as it was saved', async t => {
  const { path, tables } = await setup(t);
  assert.deepEqual(tables.read(), { revision: 0, orderChanged: 0, goals: [], deleted: {}, tabs: [] });
  const file = { id: 'f1', name: 'a.ts', kind: 'script', mime: 'text/plain', language: 'ts', encoding: 'utf8', size: 3, createdAt: '2026-01-01' };
  const tree = task('root', {
    code: 'kfm', lastNumber: 9, sharedIds: true, reviewStep: true, formerIds: [{ id: 'id_1' }], shortId: 'gl_kfm',
    children: [
      { id: 'bare', title: 'Only a title' },
      { title: 'Other order', notes: 'x', newField: 1, children: [], id: 'order', completed: true, attachments: [{ content: 'b', ...file, id: 'f3' }] },
      task('full', {
        completed: true, collapsed: true, notes: 'Line 1\nLine 2 "quoted" 🎉', deadline: '2026-12-31', assignee: 'claude:max', number: 1, shortId: 'gl_kfm1',
        review: 'waiting', workers: [{ id: 'claude:max', firstAt: 'a', lastAt: 'b' }],
        attachments: [{ ...file, content: 'a;\n' }, { ...file, id: 'f2', sha256: 'ab'.repeat(32) }],
        children: [task('deep', { children: [task('deeper')] })],
      }),
      task('odd', { completed: null, notes: '', attachments: [], number: 1.5, deadline: 5, futureField: { a: [1, null] } }),
      // A title cut in the middle of an emoji, and one with a zero character.
      task('cut', { title: 'Party \ud83c', notes: 'a\0b' }),
      task('cut-file', { attachments: [{ ...file, content: 'x\0y\ud83c' }] }),
    ],
  });
  const tabs: Tab[] = [{ id: 'one', tree }, goal('two', [task('b'), task('a')])];
  save(tables, tabs, { old: 1 });
  assert.deepEqual(tables.read().tabs, tabs);
  assert.equal(JSON.stringify(tables.read().tabs), JSON.stringify(tabs), 'also the order of the fields');
  assert.deepEqual(tables.read().deleted, { old: 1 });
  // Another process sees the same.
  const other = openTables(path);
  t.after(() => other.close());
  assert.deepEqual(other.read(), tables.read());
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('text keeps a byte order mark at its start, also when Goaal 1.5.0 saved the file without it', async t => {
  const { path, tables } = await setup(t);
  const attachment = (id: string, content: string, more: object = {}) => ({ id, name: 'a.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content, size: Buffer.byteLength(content), createdAt: '2026-01-01', ...more });
  const attachments = [attachment('one', '\uFEFFhello é'), attachment('two', '\uFEFF\uFEFFhello'), attachment('only', '\uFEFF'), attachment('swapped', '\uFFFEab'), attachment('none', 'hello')];
  const tabs = [goal('goal', [task('a', { title: '\uFEFFTitle', notes: '\uFEFFNotes', assignee: '\uFEFFmax', attachments })])];
  save(tables, tabs);
  assert.deepEqual(tables.read().tabs, tabs);

  // The Bun program of 1.5.0 dropped the first mark, but saved the right size.
  const database = openDatabase(path);
  t.after(() => database.close());
  database.exec("UPDATE attachments SET content = substr(content, 2) WHERE unicode(content) = 65279");
  assert.equal(database.all('SELECT content FROM attachments ORDER BY position')[0].content, 'hello é');
  assert.deepEqual(tables.read().tabs, tabs);
  // Saving the goal again repairs the rows.
  save(tables, tabs);
  assert.deepEqual(database.all('SELECT content FROM attachments ORDER BY position').map(row => row.content), attachments.map(file => file.content));

  // Any other wrong size is still damage, and is not hidden.
  database.exec("UPDATE attachments SET content = 'hell' WHERE position = 4");
  assert.equal(tables.read().tabs[0].tree.children![0].attachments![4].content, 'hell');
});

test('an edit writes only the rows that changed', async t => {
  const { path, tables } = await setup(t);
  const tabs = [goal('one', Array.from({ length: 50 }, (_, i) => task(`t${i}`, { children: [task(`t${i}-child`)] })))];
  save(tables, tabs);
  const log = openDatabase(path);
  t.after(() => log.close());
  log.exec(`CREATE TABLE log (what TEXT);
    CREATE TRIGGER a AFTER UPDATE ON tasks BEGIN INSERT INTO log VALUES ('update ' || new.id); END;
    CREATE TRIGGER b AFTER INSERT ON tasks BEGIN INSERT INTO log VALUES ('insert ' || new.id); END;
    CREATE TRIGGER c AFTER DELETE ON tasks BEGIN INSERT INTO log VALUES ('delete ' || old.id); END;`);
  const written = (): unknown[] => { const rows = log.all('SELECT what FROM log').map(row => row.what); log.exec('DELETE FROM log'); return rows; };
  const list = tabs[0].tree.children!;

  list[7].completed = true;
  save(tables, tabs);
  assert.deepEqual(written(), ['update t7']);
  save(tables, tabs);
  assert.deepEqual(written(), []);
  list.push(task('new'));
  save(tables, tabs);
  assert.deepEqual(written(), ['insert new']);
  // A branch moves under a task that comes later, and a parent goes while its child stays.
  list.at(-1)!.children!.push(list.splice(49, 1)[0]);
  list.push(...list.splice(48, 1)[0].children!);
  save(tables, tabs);
  assert.deepEqual(tables.read().tabs, tabs);
  assert.ok(written().includes('delete t48'));
});

test('removing a goal removes its tasks and files, and no others', async t => {
  const { path, tables } = await setup(t);
  const withFile = (id: string): Tab => goal(id, [task('same-id', { attachments: [{ id: 'f', name: 'a', content: id }] })]);
  // Task IDs only have to be unique inside a goal here, so a copy can't overwrite the original.
  const [one, two] = [withFile('one'), withFile('two')];
  save(tables, [one, two]);
  save(tables, [two], { one: 2 });
  assert.deepEqual(tables.read().tabs, [two]);
  const database = openDatabase(path);
  t.after(() => database.close());
  assert.deepEqual(database.all('SELECT DISTINCT goal_id FROM tasks UNION ALL SELECT goal_id FROM attachments').map(row => row.goal_id), ['two', 'two']);
});

test('a save that fails or comes too late changes nothing', async t => {
  const { tables } = await setup(t);
  save(tables, [goal('one', [task('a')]), goal('two', [])]);
  const before = tables.read();
  const index = { ...before, revision: 2 };
  assert.throws(() => tables.save(0, index, []), /changed by another Goaal process/);
  // The second goal is broken, so the first is not saved either.
  assert.throws(() => tables.save(1, { ...index, goals: [index.goals[0]] }, [goal('one', []), { id: 'three', tree: task('x') }]), /FOREIGN KEY/);
  // A new goal without its tasks.
  assert.throws(() => tables.save(1, { ...index, goals: [...index.goals, { id: 'new', changed: 2, created: 2, savedAt: 'now' }] }, [goal('one', [])]), /Goal new is new/);
  assert.deepEqual(tables.read(), before);
});

test('a save can not reuse a revision, so an old copy never replaces a newer edit', async t => {
  const { path, tables } = await setup(t);
  save(tables, [goal('one', [task('a')])]);
  const other = openTables(path);
  t.after(() => other.close());
  const old = other.read();
  assert.throws(() => tables.save(1, tables.read(), [goal('one', [task('edited')])]), /higher revision/);
  assert.deepEqual(tables.read(), old);
  save(tables, [goal('one', [task('edited')])]);
  assert.throws(() => other.save(old.revision, { ...old, revision: 2 }, old.tabs), /another Goaal process/);
  assert.equal(other.read().tabs[0].tree.children![0].id, 'edited');
});

test('goals saved by a newer Goaal are refused, and left alone', async t => {
  const { path } = await setup(t);
  const database = openDatabase(path);
  t.after(() => database.close());
  database.exec('PRAGMA user_version = 99');
  assert.throws(() => openTables(path), /newer Goaal/);
  assert.equal(database.all('PRAGMA user_version')[0].user_version, 99);
});

test('several processes can open a new file and save at once without losing anything', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-sqlite-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'goaal.db');
  const script = `
    import { openTables } from ${JSON.stringify(new URL(`file://${modulePath}`).href)};
    const [path, name] = process.argv.slice(-2);
    const tables = openTables(path);
    for (let saved = 0; saved < 20;) {
      const { revision, orderChanged, goals, deleted, tabs } = tables.read();
      const next = revision + 1;
      const tab = { id: name + saved, tree: { id: 'root', title: name } };
      try { tables.save(revision, { revision: next, orderChanged, goals: [...goals, { id: tab.id, changed: next, created: next, savedAt: 'now' }], deleted }, [tab]); saved++; }
      catch (error) { if (!/another Goaal process/.test(error.message)) throw error; }
    }
    tables.close();`;
  const runs = await Promise.all(['a', 'b', 'c', 'd'].map(name => exec(process.execPath, ['--input-type=module', '-e', script, path, name])));
  // No warnings either: they would show up on every CLI command.
  assert.deepEqual(runs.map(run => run.stderr), ['', '', '', '']);
  const tables = openTables(path);
  t.after(() => tables.close());
  assert.equal(tables.read().revision, 80);
  assert.equal(new Set(tables.read().tabs.map(tab => tab.id)).size, 80);
});
