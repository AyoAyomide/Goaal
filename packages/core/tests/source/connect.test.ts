// goaal connect / disconnect: agent settings files get a goaal entry that starts this exact
// goaal, other entries and settings are kept, and broken files are never overwritten.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAgents, disconnectAgents, resolveAgents, AGENTS, type ConnectOptions } from '../../src/local/agent-connect.ts';

const command = { command: '/opt/goaal/bin/goaal', args: ['mcp'] };
const other = { command: '/usr/local/bin/goaal', args: ['mcp'] };

async function home(t: TestContext): Promise<{ root: string; options: ConnectOptions }> {
  const root = await mkdtemp(join(tmpdir(), 'goaal connect '));
  t.after(() => rm(root, { recursive: true, force: true }));
  // No `claude` on PATH, so Claude Code's file is edited directly.
  return { root, options: { home: root, env: { PATH: '' }, platform: 'darwin' } };
}
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

test('connect adds goaal to every agent found and keeps their other settings', async t => {
  const { root, options } = await home(t);
  const desktop = join(root, 'Library', 'Application Support', 'Claude');
  await mkdir(desktop, { recursive: true });
  await mkdir(join(root, '.cursor'));
  await mkdir(join(root, '.codex'));
  await writeFile(join(root, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' }, goaal: { command: 'node', args: ['/old/server/mcp.js'] } } }));
  await writeFile(join(root, '.codex', 'config.toml'), 'model = "o"\n\n[mcp_servers.goaal]\ncommand = "old"\n\n[mcp_servers.goaal.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "z"\n');

  const results = await connectAgents(AGENTS, command, options);
  assert.deepEqual(results.map(result => result.status), ['connected', 'connected', 'connected', 'connected']);
  const claude = await json(join(root, '.claude.json'));
  assert.equal(claude.theme, 'dark');
  assert.deepEqual(claude.mcpServers, { other: { command: 'x' }, goaal: command });
  assert.deepEqual((await json(join(desktop, 'claude_desktop_config.json'))).mcpServers.goaal, command);
  assert.deepEqual((await json(join(root, '.cursor', 'mcp.json'))).mcpServers.goaal, command);
  const codex = await readFile(join(root, '.codex', 'config.toml'), 'utf8');
  assert.equal(codex, 'model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n\n[mcp_servers.goaal]\ncommand = "/opt/goaal/bin/goaal"\nargs = ["mcp"]\n');

  // Uninstall removes only entries that start this goaal.
  await writeFile(join(root, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { goaal: other } }));
  const removed = await disconnectAgents(AGENTS, options, command);
  assert.deepEqual(removed.map(result => result.status), ['removed', 'removed', 'skipped', 'removed']);
  assert.deepEqual((await json(join(root, '.claude.json'))).mcpServers, { other: { command: 'x' } });
  assert.deepEqual((await json(join(root, '.cursor', 'mcp.json'))).mcpServers.goaal, other);
  assert.equal(await readFile(join(root, '.codex', 'config.toml'), 'utf8'), 'model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n');
});

test('agents that are not installed are skipped, and broken settings are left alone', async t => {
  const { root, options } = await home(t);
  assert.deepEqual((await connectAgents(AGENTS, command, options)).map(result => result.status), ['not-found', 'not-found', 'not-found', 'not-found']);
  await mkdir(join(root, '.cursor'));
  await writeFile(join(root, '.cursor', 'mcp.json'), '{ not json');
  await assert.rejects(connectAgents(['cursor'], command, options), /not valid JSON/);
  assert.equal(await readFile(join(root, '.cursor', 'mcp.json'), 'utf8'), '{ not json');
});

test('agent names', () => {
  assert.deepEqual(resolveAgents('claude'), ['claude-code', 'claude-desktop']);
  assert.deepEqual(resolveAgents('Cursor'), ['cursor']);
  assert.deepEqual(resolveAgents(), AGENTS);
  assert.throws(() => resolveAgents('slack'), /Unknown agent/);
});
