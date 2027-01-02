// Folders of goals: saving, merging, moving to another shard, and files. A workspace that is not Drafts has kind 'team'.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistory } from '../../../app/src/app/history.ts';
import { readSettings } from '../../src/config.ts';
import { createGateway } from '../../src/models/gateway.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import type { Identity } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { createFileFolder } from '../../src/node/file-folder.ts';
import { deleteFolder } from '../../src/shared/folders.ts';
import { mergeWorkspace } from '../../src/shared/merge.ts';
import type { Workspace } from '../../src/shared/types.ts';

const settings = readSettings({ GOAAL_SHARDS: '2', GOAAL_MAX_FOLDERS: '3', GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS_URL: 'https://sign-in.test/keys' });
const goal = (id: string, folderId?: string, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [] }, ...(folderId ? { folderId } : {}) });
const folder = (id: string, name = id) => ({ id, name });

async function setUp(t: TestContext, { drafts = false } = {}) {
  const path = mkdtempSync(join(tmpdir(), 'goaal-folders-'));
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(path, `${name}.db`));
  t.after(() => {
    for (const database of Object.values(databases)) database.close();
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
  });
  const control = createControlTables(open('control'), settings);
  const shards: Record<string, Shard> = {};
  const shard = (id: string) => shards[id] ??= createShard(open(id), settings, createFileFolder(join(path, 'files')));
  const gateway = createGateway({ control: () => control, shard, listen: (id, access, until) => shard(id).listen(access, id, until) });
  const identity: Identity = { provider: 'https://sign-in.test', subject: 'sam' };
  let workspaceId: string | undefined;
  const call = async (method: string, body?: object, query = '') => {
    const response = await gateway.answer(identity, new Request(`http://goaal.test/api/workspace${query}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) }), workspaceId);
    return { status: response.status, body: await response.json() as any };
  };
  await call('GET');
  workspaceId = open('control').all<{ id: string }>('SELECT id FROM workspaces')[0]!.id;
  if (!drafts) open('control').run("UPDATE workspaces SET kind = 'team'");
  const place = () => control.find(identity, workspaceId) as { access: any; shardId: string };
  const read = async () => (await call('GET')).body as { revision: number; workspace: Workspace };
  return {
    call, gateway, open, place, read,
    save: (revision: number, workspace: object, changes?: object) => call('PUT', { revision, workspace, changes }),
    tool: async (name: string, args = {}) => {
      const { result, error } = await shard(place().shardId).callTool(place().access, name, args);
      if (error) throw new Error(error);
      return JSON.parse(result!);
    },
    // Goal -> its folder, and the names of the folders.
    shape: async () => {
      const { workspace } = await read();
      return { goals: Object.fromEntries(workspace.tabs.map(tab => [tab.tree.title, tab.folderId ?? null])), folders: workspace.folders?.map(({ name }) => name) };
    },
  };
}

test('saves folders, and sends only what changed', async t => {
  const { save, read, call, shape } = await setUp(t);
  const first = await save(0, { tabs: [goal('a', 'f1'), goal('b')], folders: [folder('f1', 'Work'), folder('f2', 'Home')] });
  assert.equal(first.status, 200);
  assert.equal(JSON.stringify(await read()), JSON.stringify(first.body), 'the same text');
  assert.deepEqual(await shape(), { goals: { a: 'f1', b: null }, folders: ['Work', 'Home'] });

  // Only another folder for one goal.
  const { workspace } = await read();
  workspace.tabs[1]!.folderId = 'f2';
  await save(1, workspace);
  const moved = (await call('GET', undefined, '?since=1')).body;
  assert.deepEqual([moved.revision, moved.changed.map((tab: any) => [tab.id, tab.folderId]), moved.folders.length], [2, [['tab_b', 'f2']], 2]);

  // Only a name and the order.
  workspace.folders = [folder('f2', 'House'), folder('f1', 'Work')];
  await save(2, workspace);
  const renamed = (await call('GET', undefined, '?since=2')).body;
  assert.deepEqual([renamed.revision, renamed.changed, renamed.folders], [3, [], [folder('f2', 'House'), folder('f1', 'Work')]]);
  assert.equal((await save(3, workspace)).body.revision, 3, 'nothing changed');
  // Out of the folder again.
  delete workspace.tabs[1]!.folderId;
  await save(3, workspace);
  assert.deepEqual((await shape()).goals, { a: 'f1', b: null });
});

test('a save from an older Goaal leaves the folders alone', async t => {
  const { save, read, shape, tool } = await setUp(t);
  await save(0, { tabs: [goal('a', 'f1'), goal('b')], folders: [folder('f1')] });
  assert.equal((await save(1, { tabs: [goal('b'), goal('a', undefined, 'A'), goal('c')] })).status, 200);
  assert.deepEqual(await shape(), { goals: { b: null, A: 'f1', c: null }, folders: ['f1'] });
  // Also from an older revision.
  await tool('rename_goal', { tabId: 'tab_b', title: 'B' });
  assert.equal((await save(2, { tabs: [goal('b'), goal('a', undefined, 'AA'), goal('c')] }, { goals: ['tab_a'], order: false })).status, 200);
  assert.deepEqual(await shape(), { goals: { B: null, AA: 'f1', c: null }, folders: ['f1'] });
  assert.equal((await read()).revision, 4);
});

test('merges what two tabs changed', async t => {
  const { save, shape } = await setUp(t);
  const start = { tabs: [goal('a'), goal('b')], folders: [folder('f1')] };
  await save(0, start);
  // One tab puts a goal in a folder, and the other makes a folder.
  assert.equal((await save(1, { ...start, tabs: [goal('a', 'f1'), goal('b')] }, { goals: ['tab_a'], order: false })).status, 200);
  assert.equal((await save(1, { ...start, folders: [folder('f1'), folder('f2')] }, { goals: [], order: false, folders: true })).status, 200);
  assert.deepEqual(await shape(), { goals: { a: 'f1', b: null }, folders: ['f1', 'f2'] });
  // Both change the list, or the same goal: the second tab merges them first.
  const late = await save(2, { ...start, folders: [folder('f1', 'Late')] }, { goals: [], order: false, folders: true });
  assert.equal(late.status, 409);
  assert.equal((await save(1, { ...start, tabs: [goal('a', undefined, 'Late'), goal('b')] }, { goals: ['tab_a'], order: false })).status, 409);
  const mine = { tabs: late.body.workspace.tabs, folders: [folder('f1', 'Late')] };
  const merged = mergeWorkspace({ ...mine, folders: start.folders }, mine, late.body.workspace);
  assert.equal((await save(3, merged)).status, 200);
  assert.deepEqual((await shape()).folders, ['Late', 'f2']);
});

test('deleting a folder deletes its goals, but not one that someone puts in it at that moment', async t => {
  const { save, shape, open, place } = await setUp(t);
  const start: Workspace = { tabs: [goal('a', 'f1'), goal('b'), goal('c')], folders: [folder('f1')] };
  const without = structuredClone(start);
  deleteFolder(without, 'f1');
  const hint = { goals: ['tab_a'], order: false, folders: true };
  const putIn = { ...start, tabs: [goal('a', 'f1'), goal('b', 'f1'), goal('c')] };

  await save(0, start);
  assert.equal((await save(1, putIn, { goals: ['tab_b'], order: false })).status, 200);
  assert.equal((await save(1, without, hint)).status, 200);
  assert.deepEqual(await shape(), { goals: { b: null, c: null }, folders: [] });
  assert.equal(open(place().shardId).all("SELECT 1 FROM goals WHERE id = 'tab_a' AND deleted_at IS NOT NULL").length, 1, 'kept for a while, like any deleted goal');

  // Undo brings back both, and the other way around the goal stays too.
  assert.equal((await save(3, start)).status, 200);
  assert.deepEqual(await shape(), { goals: { a: 'f1', b: null, c: null }, folders: ['f1'] });
  assert.equal((await save(4, without, hint)).status, 200);
  assert.equal((await save(4, putIn, { goals: ['tab_b'], order: false })).status, 200);
  assert.deepEqual(await shape(), { goals: { b: null, c: null }, folders: [] });
});

test('Drafts have no folders', async t => {
  const { save, read, tool, shape } = await setUp(t, { drafts: true });
  const refused = await save(0, { tabs: [goal('a', 'f1')], folders: [folder('f1')] });
  assert.equal(refused.status, 413);
  assert.match(refused.body.error, /Drafts have no folders/);
  assert.equal((await save(0, { tabs: [goal('a', 'f1')], folders: [] })).status, 200);
  assert.deepEqual(Object.keys((await read()).workspace), ['tabs']);
  assert.equal((await read()).workspace.tabs[0]!.folderId, undefined);
  // The goals of a backup come without them.
  const { foldersLeftOut } = await tool('import_workspace', { data: { workspace: { tabs: [goal('x', 'f1')], folders: [folder('f1')] } }, mode: 'append_tab' });
  assert.equal(foldersLeftOut, 1);
  assert.deepEqual(await shape(), { goals: { a: null, x: null }, folders: undefined });
});

test('refuses folders that are damaged or too many', async t => {
  const { save } = await setUp(t);
  for (const folders of [{}, [null], [folder('f1', ' ')], [folder('f1', 'x'.repeat(201))], [folder('../f')], [folder('f1'), folder('f1')]]) {
    assert.equal((await save(0, { tabs: [goal('a')], folders })).status, 400, JSON.stringify(folders).slice(0, 60));
  }
  assert.equal((await save(0, { tabs: [{ ...goal('a'), folderId: 5 }], folders: [] })).status, 400);
  const many = await save(0, { tabs: [goal('a')], folders: ['f1', 'f2', 'f3', 'f4'].map(id => folder(id)) });
  assert.equal(many.status, 413);
  assert.match(many.body.error, /3 folders/);
});

test('a move to another shard, and a file, take the folders along', async t => {
  const { save, read, tool, shape, gateway, place, open } = await setUp(t);
  await save(0, { tabs: [goal('a', 'f1'), goal('b', 'f2'), goal('c')], folders: [folder('f1', 'Work'), folder('f2', 'Home')] });
  const before = await read();
  const { access: { workspaceId }, shardId } = place();
  await gateway.moveWorkspace(workspaceId, shardId === 'shard_0' ? 'shard_1' : 'shard_0');
  assert.notEqual(place().shardId, shardId);
  assert.deepEqual(await read(), before);
  for (const table of ['folders', 'goal_folders']) assert.deepEqual(open(shardId).all(`SELECT * FROM ${table}`), [], table);

  const data = await tool('export_workspace');
  await tool('import_workspace', { data, mode: 'replace' });
  const { workspace } = await read();
  assert.deepEqual(workspace.folders!.map(({ name }) => name), ['Work', 'Home']);
  assert.ok(workspace.folders!.every(({ id }) => !['f1', 'f2'].includes(id)), 'a copy has its own IDs');
  assert.deepEqual(workspace.tabs.map(tab => tab.folderId), [workspace.folders![0]!.id, workspace.folders![1]!.id, undefined]);
  // One goal has no folder in its file.
  assert.ok(!JSON.stringify(await tool('export_goal', { tabId: workspace.tabs[0]!.id })).includes('folder'));
  assert.deepEqual((await shape()).goals, { a: workspace.folders![0]!.id, b: workspace.folders![1]!.id, c: null });
});

test('a database from before folders gets them when it is opened', async t => {
  const path = mkdtempSync(join(tmpdir(), 'goaal-folders-'));
  const database = openDatabase(join(path, 'shard.db'));
  t.after(() => { database.close(); rmSync(path, { recursive: true, force: true, maxRetries: 5 }); });
  const files = createFileFolder(join(path, 'files'));
  createShard(database, settings, files).addWorkspace('w1');
  database.run('DROP TABLE goal_folders');
  database.run('DROP TABLE folders');
  const shard = createShard(database, settings, files);
  await shard.use({ workspaceId: 'w1', role: 'owner', folders: true }, ({ repository }) => repository.update(workspace => {
    assert.deepEqual(workspace, { tabs: [], folders: [] });
    Object.assign(workspace, { tabs: [goal('a', 'f1')], folders: [folder('f1')] });
  }));
  assert.equal(database.all('SELECT * FROM goal_folders').length, 1);
});

const goalsOf = (result: ReturnType<ReturnType<typeof createHistory>['undo']>) => result && result !== 'owner-only' ? result.workspace : result;
test('undo in the web app brings a folder back with its goals', () => {
  const start: Workspace = { tabs: [goal('a', 'f1'), goal('b')], folders: [folder('f1')] };
  const history = createHistory(start);
  const next = structuredClone(start);
  deleteFolder(next, 'f1');
  history.record(next);
  assert.deepEqual(goalsOf(history.undo()), start);
  assert.deepEqual(goalsOf(history.redo()), next);
  // Undoing something else leaves folders from others alone.
  const typed = structuredClone(next);
  typed.tabs[0]!.tree.title = 'B';
  history.record(typed);
  history.follow({ ...typed, tabs: [{ ...typed.tabs[0]!, folderId: 'f2' }], folders: [folder('f2')] });
  assert.deepEqual(goalsOf(history.undo()), { tabs: [goal('b', 'f2')], folders: [folder('f2')] });
});

test('undo stops at a step that only the owner can take back', () => {
  const start: Workspace = { tabs: [goal('a')], folders: [] };
  const history = createHistory(start);
  const renamed = structuredClone(start);
  renamed.tabs[0]!.tree.title = 'Renamed';
  history.record(renamed);
  const added = { ...structuredClone(renamed), tabs: [...structuredClone(renamed.tabs), goal('b')] };
  history.record(added);
  for (let time = 0; time < 2; time++) assert.equal(history.undo(false), 'owner-only');
  assert.ok(history.canUndo());
  assert.equal(history.canRedo(), false);
  // Someone deleted the new goal, so nothing is left to undo there.
  history.follow(renamed);
  assert.deepEqual(goalsOf(history.undo(false)), start);
});
