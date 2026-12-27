import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createWorkspaceRepository } from '../src/models/workspace-repository.ts';
import { workspaceStore } from '../src/local/workspace-store.ts';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

// Shapes of the CLI and MCP JSON output these tests read.
interface GoalOutput { tabId: string; rootId: string }
interface TaskOutput { added: { id: string } }
interface ToggleOutput { completed: boolean }
interface ListOutput { goals: { tabId: string }[] }
interface ExportOutput { workspace: Workspace }
interface ExecError { code: number; stderr: string }
type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
type ConfigureServer = (server: { middlewares: { use: (middleware: Middleware) => void } }) => void;

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
const mcpPath = fileURLToPath(new URL('../../cli/bin/mcp.ts', import.meta.url));

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async <T = unknown>(...args: string[]): Promise<T> => {
    const { stdout } = await exec(process.execPath, [cliPath, ...args], { env, cwd: tmpdir() });
    return JSON.parse(stdout) as T;
  };
  return { directory, env, cli, repository: createWorkspaceRepository(directory) };
}

test('Goaal shows help and keeps the old CLI alias working', async t => {
  const { env, cli, repository } = await fixture(t);
  const help = await exec(process.execPath, [cliPath, '--help'], { env, cwd: tmpdir() });
  assert.match(help.stdout, /Usage: goaal/);
  assert.equal(help.stderr, '');
  assert.equal((await repository.read()).workspace, null);
  await assert.rejects(exec(process.execPath, [cliPath, 'unknown-command'], { env }), (error: ExecError) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /unknown command|too many arguments/);
    return true;
  });
});

test('CLI works without Vite, persists across processes, and validates before writing', async t => {
  const { cli, repository, directory, env } = await fixture(t);
  assert.deepEqual(await cli('list'), { goals: [] });
  const goal = await cli<GoalOutput>('goal', 'create', 'Standalone goal', '--template', 'blank');
  const task = await cli<TaskOutput>('task', 'add', 'A quoted task title', '--tab', goal.tabId);
  const done = await cli<ToggleOutput>('task', 'toggle', task.added.id, '--done');
  assert.equal(done.completed, true);
  await cli('task', 'rename', task.added.id, 'Renamed task');
  await cli('task', 'collapse', goal.rootId);
  await cli('deadline', 'set', '2027-01-01T12:00:00Z', '--tab', goal.tabId);
  await cli('goal', 'rename', 'Renamed goal', '--tab', goal.tabId);
  const tree = await exec(process.execPath, [cliPath, 'tree', goal.tabId], { env });
  assert.match(tree.stdout, /\[x\] Renamed task/);
  const backup = await cli<ExportOutput>('export');
  assert.equal(backup.workspace.tabs[0].tree.deadline, '2027-01-01T12:00:00.000Z');
  await writeFile(join(directory, 'backup.json'), JSON.stringify(backup));
  await cli('import', join(directory, 'backup.json'));
  assert.equal((await cli<ListOutput>('list')).goals.length, 2);
  const before = await repository.read();
  await assert.rejects(cli('task', 'add', 'Ambiguous goal'), /Specify tabId/);
  await assert.rejects(cli('deadline', 'set', 'not-a-date', '--tab', goal.tabId), /valid ISO/);
  await assert.rejects(cli('task', 'delete', goal.rootId), /Cannot delete a goal root/);
  await assert.rejects(cli('task', 'toggle', task.added.id, '--done', '--undone'), /either --done/);
  assert.deepEqual(await repository.read(), before);
  await cli('task', 'delete', task.added.id);
  await cli('deadline', 'clear', '--tab', goal.tabId);
  await cli('goal', 'close', goal.tabId);
  const last = (await cli<ListOutput>('list')).goals[0]!;
  await assert.rejects(cli('goal', 'close', last.tabId), /last remaining goal/);
});

test('real MCP handshake, tools/list, tools/call, errors, and CLI share one file', async t => {
  const { cli, env, repository } = await fixture(t);
  const client = new Client({ name: 'goaal-test-client', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [mcpPath], env, stderr: 'pipe', cwd: tmpdir() });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 41);
  assert.equal(tools.find(tool => tool.name === 'list_goals')!.annotations!.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === 'delete_node')!.annotations!.destructiveHint, true);
  const created = await client.callTool({ name: 'create_goal', arguments: { title: 'MCP goal', template: 'skill' } });
  assert.equal(created.isError, undefined);
  const goal = created.structuredContent as GoalOutput;
  assert.equal((await cli<ListOutput>('list')).goals[0]!.tabId, goal.tabId);
  const task = await cli<TaskOutput>('task', 'add', 'CLI task', '--tab', goal.tabId);
  const changed = await client.callTool({ name: 'toggle_task', arguments: { nodeId: task.added.id, completed: true } });
  assert.equal((changed.structuredContent as ToggleOutput).completed, true);
  const map = await client.callTool({ name: 'get_goal_map', arguments: { tabId: goal.tabId } });
  assert.equal((map.structuredContent as { tree: GoalNode }).tree.children!.find(node => node.id === task.added.id)!.completed, true);
  const before = await repository.read();
  const invalid = await client.callTool({ name: 'add_task', arguments: { title: '' } });
  assert.equal(invalid.isError, true);
  const missing = await client.callTool({ name: 'rename_goal', arguments: { title: 'Nope', tabId: 'missing' } });
  assert.equal(missing.isError, true);
  assert.deepEqual(await repository.read(), before);
});

test('simultaneous CLI processes and browser API writes do not lose tasks', async t => {
  const { cli, directory, repository } = await fixture(t);
  const goal = await cli<GoalOutput>('goal', 'create', 'Concurrent goal');
  const plugin = workspaceStore({ directory });
  let handler: Middleware | undefined;
  (plugin.configureServer as ConfigureServer).call(plugin, { middlewares: { use: middleware => { handler = middleware; } } });
  const server = createServer((req, res) => handler!(req, res, () => { res.writeHead(404).end(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspace`;
  const initial = await repository.read();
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
  const saved = await repository.read();
  assert.equal(saved.revision, initial.revision + 9);
  const children = saved.workspace!.tabs[0]!.tree.children!;
  assert.equal(children.filter(node => node.title.startsWith('Parallel ')).length, 8);
  assert.equal(children.filter(node => node.id === 'browser-task').length, 1);
  const stale = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(initial) });
  assert.equal(stale.status, 409);
  assert.deepEqual(await repository.read(), saved);
});

test('malformed imports and corrupt files cannot overwrite saved data', async t => {
  const { cli, directory, repository } = await fixture(t);
  await cli('goal', 'create', 'Keep this');
  const before = await readFile(repository.file, 'utf8');
  const invalidFile = join(directory, 'invalid.json');
  await writeFile(invalidFile, '{"workspace":{"tabs":[{"tree":{"title":"Broken","children":42}}]}}');
  await assert.rejects(cli('import', invalidFile, '--replace'), /Invalid imported task tree/);
  assert.equal(await readFile(repository.file, 'utf8'), before);
  await assert.rejects(cli('import', join(directory, 'missing.json')), /File not found: .*missing\.json/);
  const notJson = join(directory, 'notes.txt');
  await writeFile(notJson, 'not json');
  await assert.rejects(cli('import', notJson), /it is not a Goaal JSON backup\./);
  assert.equal(await readFile(repository.file, 'utf8'), before);
  await writeFile(repository.file, '{broken');
  await assert.rejects(cli('goal', 'create', 'Do not overwrite'));
  assert.equal(await readFile(repository.file, 'utf8'), '{broken');
});
