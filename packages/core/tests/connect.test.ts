import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { goaal } from './program.ts';

const other = { command: '/usr/local/bin/goaal', args: ['mcp'] };
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));

// A home folder with no `claude` on PATH, so Claude Code's file is edited directly.
async function setup(t: TestContext) {
  const one = goaal(t, { name: 'connect', env: { PATH: '', APPDATA: '', XDG_CONFIG_HOME: '', CODEX_HOME: '' } });
  const { mcpServers } = await one.cli<{ mcpServers: { goaal: { command: string; args: string[] } } }>('connect', '--print');
  const desktop = { darwin: ['Library', 'Application Support'], win32: ['AppData', 'Roaming'] }[process.platform as string] ?? ['.config'];
  return { ...one, command: mcpServers.goaal, files: {
    code: join(one.home, '.claude.json'), desktop: join(one.home, ...desktop, 'Claude', 'claude_desktop_config.json'),
    cursor: join(one.home, '.cursor', 'mcp.json'), codex: join(one.home, '.codex', 'config.toml'),
  } };
}

test('connect adds goaal to every agent found and keeps their other settings', async t => {
  const { run, command, files } = await setup(t);
  assert.equal(command.args.at(-1), 'mcp');
  for (const file of [files.desktop, files.cursor, files.codex]) await mkdir(dirname(file), { recursive: true });
  await writeFile(files.code, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' }, goaal: { command: 'node', args: ['/old/server/mcp.js'] } } }));
  await writeFile(files.codex, 'model = "o"\n\n[mcp_servers.goaal]\ncommand = "old"\n\n[mcp_servers.goaal.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "z"\n');

  assert.equal((await run(['connect'])).code, 0);
  const code = await json(files.code);
  assert.equal(code.theme, 'dark');
  assert.deepEqual(code.mcpServers, { other: { command: 'x' }, goaal: command });
  assert.deepEqual((await json(files.desktop)).mcpServers.goaal, command);
  assert.deepEqual((await json(files.cursor)).mcpServers.goaal, command);
  const quoted = `command = ${JSON.stringify(command.command)}\nargs = ${JSON.stringify(command.args)}\n`;
  assert.equal(await readFile(files.codex, 'utf8'), `model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n\n[mcp_servers.goaal]\n${quoted}`);

  assert.equal((await run(['disconnect'])).code, 0);
  assert.deepEqual((await json(files.code)).mcpServers, { other: { command: 'x' } });
  assert.equal((await json(files.cursor)).mcpServers?.goaal, undefined);
  assert.equal(await readFile(files.codex, 'utf8'), 'model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n');
});

test('one agent can be connected, and the others are left alone', async t => {
  const { run, command, files } = await setup(t);
  for (const file of [files.cursor, files.codex]) await mkdir(dirname(file), { recursive: true });
  await writeFile(files.codex, 'model = "o"\n');
  await writeFile(files.cursor, JSON.stringify({ mcpServers: { goaal: other } }));
  assert.equal((await run(['connect', 'Cursor'])).code, 0);
  assert.deepEqual((await json(files.cursor)).mcpServers.goaal, command);
  assert.equal(await readFile(files.codex, 'utf8'), 'model = "o"\n');
});

test('agents that are not installed are skipped, and broken settings are left alone', async t => {
  const { run, files } = await setup(t);
  const none = await run(['connect']);
  assert.equal(none.code, 1);
  assert.match(none.out, /No supported agent was found/);
  await mkdir(dirname(files.cursor));
  await writeFile(files.cursor, '{ not json');
  const broken = await run(['connect', 'cursor']);
  assert.equal(broken.code, 1);
  assert.match(broken.err, /not valid JSON/);
  assert.equal(await readFile(files.cursor, 'utf8'), '{ not json');
  assert.match((await run(['connect', 'slack'])).err, /Unknown agent/);
});
