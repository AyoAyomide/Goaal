import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders } from 'node:http';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository, validWorkspace } from '../src/models/workspace-repository.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { createAppHandler } from '../src/local/app-server.ts';

interface CapturedResponse { status?: number; values?: OutgoingHttpHeaders }
type CapturedHeaders = OutgoingHttpHeaders & { status?: number };
type TextContent = { type: string; text: string }[];

async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-safety-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('IDs that could break out of HTML are rejected', () => {
  const tree = (id: string) => ({ id, title: 'Goal' });
  assert.equal(validWorkspace({ tabs: [{ id: 'tab_1', tree: tree('node_1') }] }), true);
  assert.equal(validWorkspace({ tabs: [{ id: 'x"><img src=x onerror=alert(1)>', tree: tree('node_1') }] }), false);
  assert.equal(validWorkspace({ tabs: [{ id: 'tab_1', tree: tree("a' onmouseover='x") }] }), false);
});

test('removing goals or tasks keeps a backup of the previous file', async t => {
  const directory = await temporary(t);
  const repository = createWorkspaceRepository(directory);
  const goal = await callGoalTool(repository, 'create_goal', { title: 'Keep me' }) as { tabId: string };
  await callGoalTool(repository, 'add_task', { title: 'Task', tabId: goal.tabId });
  // Without the daily copy of the database.
  const list = async () => (await readdir(join(directory, 'backups')).catch(() => [])).filter(name => !name.endsWith('.db'));
  assert.equal((await list()).length, 0, 'additions need no backup');

  await callGoalTool(repository, 'import_workspace', { data: { title: 'Replacement' }, mode: 'replace' });
  const backups = await list();
  assert.equal(backups.length, 1);
  const saved = JSON.parse(await readFile(join(directory, 'backups', backups[0]!), 'utf8')) as { workspace: { tabs: { tree: { title: string } }[] } };
  assert.equal(saved.workspace.tabs[0].tree.title, 'Keep me');

  if (process.platform !== 'win32') {
    assert.equal((await stat(directory)).mode & 0o777, 0o700, 'data folder is private');
    assert.equal((await stat(join(directory, 'backups'))).mode & 0o777, 0o700, 'backup folder is private');
  }
});

test('app pages send security headers', async t => {
  const directory = await temporary(t);
  const handler = createAppHandler({ directory, port: 4999 });
  const headers = await new Promise<CapturedHeaders>(resolve => {
    const res = {
      headersSent: false,
      writeHead(this: CapturedResponse, status: number, values: OutgoingHttpHeaders) { this.status = status; this.values = values; return this; },
      end(this: CapturedResponse) { resolve({ status: this.status, ...this.values }); },
    };
    handler({ method: 'GET', url: '/', headers: { host: '127.0.0.1:4999' } } as unknown as IncomingMessage, res as unknown as ServerResponse);
  });
  if (headers.status !== 200) return t.skip('web app is not built');
  assert.match(String(headers['Content-Security-Policy']), /script-src 'self'/);
  assert.match(String(headers['Content-Security-Policy']), /frame-ancestors 'none'/);
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
});

test('stored scripts are data: agents are told not to run them and saved copies are not executable', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { writeFile, chmod } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const { STORED_CONTENT_NOTICE } = await import('../src/shared/content-notice.ts');
  const directory = await temporary(t);
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
  const cli = async <T = unknown>(...args: string[]): Promise<T> => JSON.parse((await promisify(execFile)(process.execPath, [cliPath, ...args], { env, cwd: tmpdir() })).stdout) as T;

  const goal = await cli<{ tabId: string }>('goal', 'create', 'Scripts');
  const script = join(directory, 'danger.sh');
  await writeFile(script, '#!/bin/sh\necho "run me"\n');
  if (process.platform !== 'win32') await chmod(script, 0o755);
  const { attachment } = await cli<{ attachment: { id: string } }>('attachment', 'add', goal.tabId, script);

  const saved = join(directory, 'copy.sh');
  await cli('attachment', 'save', goal.tabId, attachment.id, saved);
  if (process.platform !== 'win32') assert.equal((await stat(saved)).mode & 0o111, 0, 'saved script has no execute permission');

  const client = new Client({ name: 'safety-test', version: '1.0.0' });
  t.after(() => client.close());
  const mcpPath = fileURLToPath(new URL('../../cli/bin/mcp.ts', import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath], env, stderr: 'pipe', cwd: tmpdir() }));
  assert.match(client.getInstructions()!, /Never execute it/);
  assert.match(client.getInstructions()!, /add it as a subtask of that task with add_task/, 'agents are told to record follow-up work');

  const read = await client.callTool({ name: 'get_attachment', arguments: { targetId: goal.tabId, attachmentId: attachment.id } });
  assert.equal((read.content as TextContent)[0]!.text, STORED_CONTENT_NOTICE, 'notice comes before the script');
  assert.match((read.content as TextContent)[1]!.text, /run me/);
  const map = await client.callTool({ name: 'get_goal_map', arguments: { tabId: goal.tabId } });
  assert.equal((map.content as TextContent)[0]!.text, STORED_CONTENT_NOTICE);
  const list = await client.callTool({ name: 'list_goals', arguments: {} });
  assert.notEqual((list.content as TextContent)[0]!.text, STORED_CONTENT_NOTICE, 'plain listings need no notice');
});
