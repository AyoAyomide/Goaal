import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { goaal } from './program.ts';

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
  const { run, command, files, home } = await setup(t);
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
  const claudeSettings = join(home, '.claude', 'settings.json');
  assert.match((await json(claudeSettings)).hooks.Stop[0].hooks[0].command, /hook stop$/);

  // Stop hook fails open with 0 bytes when no task is claimed.
  const quiet = await run(['hook', 'stop']);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.out.trim(), '');

  assert.equal((await run(['disconnect'])).code, 0);
  assert.deepEqual((await json(files.code)).mcpServers, { other: { command: 'x' } });
  assert.equal((await json(files.cursor)).mcpServers?.goaal, undefined);
  assert.equal((await json(claudeSettings)).hooks, undefined);
  assert.equal(await readFile(files.codex, 'utf8'), 'model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n');
});

test('goaal CLI tracks started tasks for hook stop and finishes without repeating agent/claim IDs', async t => {
  const one = goaal(t, { name: 'cli-work-hook' });
  const { rootId } = await one.cli<{ rootId: string }>('goal', 'create', 'CLI hook goal');
  const { added } = await one.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Ship CLI fix', '--parent', rootId);

  // Start via CLI -> hook stop blocks with the task ID.
  await one.cli('task', 'start', added.shortId, '--provider', 'claude-code', '--name', 'Claude');
  const blocked = await one.run(['hook', 'stop']);
  assert.equal(blocked.code, 0);
  const decision = JSON.parse(blocked.out);
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, new RegExp(added.shortId));

  // Progress and finish work via CLI without passing --agent or --claim.
  const progress = await one.cli<{ workingNow: string }>('task', 'progress', added.shortId, '--summary', 'Halfway', '--next', 'Finish up');
  assert.equal(progress.workingNow, 'Claude');
  const finished = await one.cli<{ task: { state: string } }>('task', 'finish', added.shortId, '--summary', 'All done');
  assert.equal(finished.task.state, 'complete');

  // Once finished, hook stop emits 0 bytes again.
  const clear = await one.run(['hook', 'stop']);
  assert.equal(clear.code, 0);
  assert.equal(clear.out.trim(), '');
});
