import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

// Shapes of the CLI and MCP JSON output these tests read.
interface GoalOutput { tabId: string; rootId: string }
interface TaskOutput { added: { id: string } }
interface ToggleOutput { completed: boolean }
interface ListOutput { goals: { tabId: string }[] }
interface ExportOutput { workspace: Workspace }

const fixture = (t: TestContext) => goaal(t, { name: 'integration' });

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
  const file = await cli<GoalNode>('goal', 'export', goal.tabId);
  assert.equal(file.title, 'Renamed goal');
  await writeFile(join(directory, 'goal.json'), JSON.stringify(file));
  const { importedTabIds } = await cli<{ importedTabIds: string[] }>('import', join(directory, 'goal.json'));
  assert.equal((await cli<ListOutput>('list')).goals.length, 3);
  assert.match(await cli('tree', importedTabIds[0]), /\[x\] Renamed task/);
  await cli('goal', 'close', importedTabIds[0]);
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
  await cli('goal', 'close', last.tabId);
  assert.deepEqual((await cli<ListOutput>('list')).goals, []);
});

test('an exported goal goes to a new file, and back from the encodings of Windows', async t => {
  const { cli, run, tool, directory } = fixture(t);
  const { tabId } = await cli<GoalOutput>('goal', 'create', 'Zoë 👍');
  const file = join(directory, 'goal.json');
  assert.deepEqual(await cli('goal', 'export', tabId, '--output', file), { saved: file });
  const text = await readFile(file, 'utf8');
  assert.equal(JSON.parse(text).title, 'Zoë 👍');
  await assert.rejects(cli('export', '--output', file), /already exists/);
  assert.equal(await readFile(file, 'utf8'), text);
  for (const bytes of [Buffer.from(`\uFEFF${text}`), Buffer.from(`\uFEFF${text}`, 'utf16le'), Buffer.from(`\uFEFF${text}`, 'utf16le').swap16()]) {
    await writeFile(file, bytes);
    await cli('import', file);
  }
  assert.deepEqual((await cli<{ goals: { title: string }[] }>('list')).goals.map(goal => goal.title), Array(4).fill('Zoë 👍'));

  // An image whose file is lost is left out and named. The rest can be imported.
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64');
  await tool('add_attachment', { targetId: tabId, name: 'lost.png', encoding: 'base64', content: image.toString('base64') });
  await tool('add_attachment', { targetId: tabId, name: 'plan.md', content: '# Plan' });
  assert.equal((await tool('export_goal', { tabId })).missingImages, undefined);
  const files = join(directory, 'files');
  for (const workspaceId of await readdir(files)) for (const name of await readdir(join(files, workspaceId))) if (/^[a-f0-9]{64}$/.test(name)) await rm(join(files, workspaceId, name));
  const { code, out, err } = await run(['goal', 'export', tabId]);
  assert.equal(code, 0);
  assert.match(err, /lost\.png/);
  const exported = JSON.parse(out);
  assert.deepEqual(exported.missingImages, ['lost.png']);
  assert.deepEqual(exported.attachments.map((item: { name: string }) => item.name), ['plan.md']);
  await tool('import_workspace', { data: exported });
});

test('real MCP handshake, tools/list, tools/call, errors, and CLI share one file', async t => {
  const { cli, mcp, read } = fixture(t);
  const client = await mcp();
  const { result: { tools } } = await client.request<{ result: { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }; _meta?: Record<string, unknown> }[] } }>('tools/list');
  assert.equal(tools.length, 64);
  assert.deepEqual(tools.find(tool => tool.name === 'add_attachment')!._meta?.['openai/fileParams'], ['file']);
  assert.ok(tools.some(tool => tool.name === 'create_attachment_upload'));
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
