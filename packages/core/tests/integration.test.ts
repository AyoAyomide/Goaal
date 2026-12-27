import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

// Shapes of the CLI and MCP JSON output these tests read.
interface GoalOutput { tabId: string; rootId: string }
interface TaskOutput { added: { id: string } }
interface ToggleOutput { completed: boolean }
interface ListOutput { goals: { tabId: string }[] }
interface ExportOutput { workspace: Workspace }

const fixture = (t: TestContext) => goaal(t, { name: 'integration' });

test('Goaal shows help and keeps the old CLI alias working', async t => {
  const { run, directory } = fixture(t);
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: goaal/);
  assert.equal(help.err, '');
  assert.deepEqual(await readdir(directory), [], 'help saves nothing');
  const unknown = await run(['unknown-command']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown command|too many arguments/);
});

test('CLI works without the app, persists across processes, and validates before writing', async t => {
  const { cli, read, directory } = fixture(t);
  assert.deepEqual(await cli('list'), { goals: [] });
  const goal = await cli<GoalOutput>('goal', 'create', 'Standalone goal', '--template', 'blank');
  const task = await cli<TaskOutput>('task', 'add', 'A quoted task title', '--tab', goal.tabId);
  const done = await cli<ToggleOutput>('task', 'toggle', task.added.id, '--done');
  assert.equal(done.completed, true);
  await cli('task', 'rename', task.added.id, 'Renamed task');
  await cli('task', 'collapse', goal.rootId);
  await cli('deadline', 'set', '2027-01-01T12:00:00Z', '--tab', goal.tabId);
  await cli('goal', 'rename', 'Renamed goal', '--tab', goal.tabId);
  assert.match(await cli('tree', goal.tabId), /\[x\] Renamed task/);
  const backup = await cli<ExportOutput>('export');
  assert.equal(backup.workspace.tabs[0].tree.deadline, '2027-01-01T12:00:00.000Z');
  await writeFile(join(directory, 'backup.json'), JSON.stringify(backup));
  await cli('import', join(directory, 'backup.json'));
  assert.equal((await cli<ListOutput>('list')).goals.length, 2);
  const before = await read();
  await assert.rejects(cli('task', 'add', 'Ambiguous goal'), /Specify tabId/);
  await assert.rejects(cli('deadline', 'set', 'not-a-date', '--tab', goal.tabId), /valid ISO/);
  await assert.rejects(cli('task', 'delete', goal.rootId), /Cannot delete a goal root/);
  await assert.rejects(cli('task', 'toggle', task.added.id, '--done', '--undone'), /either --done/);
  assert.deepEqual(await read(), before);
  await cli('task', 'delete', task.added.id);
  await cli('deadline', 'clear', '--tab', goal.tabId);
  await cli('goal', 'close', goal.tabId);
  const last = (await cli<ListOutput>('list')).goals[0]!;
  await assert.rejects(cli('goal', 'close', last.tabId), /last remaining goal/);
});

test('real MCP handshake, tools/list, tools/call, errors, and CLI share one file', async t => {
  const { cli, mcp, read } = fixture(t);
  const client = await mcp();
  const { result: { tools } } = await client.request<{ result: { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] } }>('tools/list');
  assert.equal(tools.length, 52);
  assert.equal(tools.find(tool => tool.name === 'list_goals')!.annotations!.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === 'delete_node')!.annotations!.destructiveHint, true);
  const created = (await client.call('create_goal', { title: 'MCP goal', template: 'skill' })).result!;
  assert.equal(created.isError, undefined);
  const goal = created.structuredContent as GoalOutput;
  assert.equal((await cli<ListOutput>('list')).goals[0]!.tabId, goal.tabId);
  const task = await cli<TaskOutput>('task', 'add', 'CLI task', '--tab', goal.tabId);
  const changed = (await client.call('toggle_task', { nodeId: task.added.id, completed: true })).result!;
  assert.equal((changed.structuredContent as ToggleOutput).completed, true);
  const map = (await client.call('get_goal_map', { tabId: goal.tabId })).result!;
  assert.equal((map.structuredContent as { tree: GoalNode }).tree.children!.find(node => node.id === task.added.id)!.completed, true);
  const before = await read();
  const invalid = (await client.call('add_task', { title: '' })).result!;
  assert.equal(invalid.isError, true);
  const missing = (await client.call('rename_goal', { title: 'Nope', tabId: 'missing' })).result!;
  assert.equal(missing.isError, true);
  assert.deepEqual(await read(), before);
});

test('simultaneous CLI processes and browser API writes do not lose tasks', async t => {
  const { cli, saved: read, url: start } = fixture(t);
  const goal = await cli<GoalOutput>('goal', 'create', 'Concurrent goal');
  const url = `${await start()}/api/workspace`;
  const initial = await read();
  async function browserEdit() {
    for (let attempt = 0; attempt < 20; attempt++) {
      const data = await (await fetch(url)).json() as { workspace: Workspace };
      data.workspace.tabs[0]!.tree.children!.push({ id: 'browser-task', title: 'Browser task', completed: false, children: [] });
      const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      if (response.status === 200) return;
      assert.equal(response.status, 409);
    }
    assert.fail('Browser edit could not acquire a current revision');
  }
  await Promise.all([browserEdit(), ...Array.from({ length: 8 }, (_, i) => cli('task', 'add', `Parallel ${i}`, '--tab', goal.tabId))]);
  const saved = await read();
  assert.equal(saved.revision, initial.revision + 9);
  const children = saved.workspace.tabs[0]!.tree.children!;
  assert.equal(children.filter(node => node.title.startsWith('Parallel ')).length, 8);
  assert.equal(children.filter(node => node.id === 'browser-task').length, 1);
  const stale = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(initial) });
  assert.equal(stale.status, 409);
  assert.deepEqual(await read(), saved);
});

test('malformed imports and corrupt files cannot overwrite saved data', async t => {
  const { cli, directory } = fixture(t);
  const file = join(directory, 'workspace.json');
  await cli('goal', 'create', 'Keep this');
  const before = await readFile(file, 'utf8');
  const invalidFile = join(directory, 'invalid.json');
  await writeFile(invalidFile, '{"workspace":{"tabs":[{"tree":{"title":"Broken","children":42}}]}}');
  await assert.rejects(cli('import', invalidFile, '--replace'), /Invalid imported task tree/);
  assert.equal(await readFile(file, 'utf8'), before);
  await assert.rejects(cli('import', join(directory, 'missing.json')), /File not found: .*missing\.json/);
  const notJson = join(directory, 'notes.txt');
  await writeFile(notJson, 'not json');
  await assert.rejects(cli('import', notJson), /it is not a Goaal JSON backup\./);
  assert.equal(await readFile(file, 'utf8'), before);
  await writeFile(file, '{broken');
  await assert.rejects(cli('goal', 'create', 'Do not overwrite'));
  assert.equal(await readFile(file, 'utf8'), '{broken');
});
