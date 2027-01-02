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
    gemini: join(one.home, '.gemini', 'settings.json'),
  } };
}

test('connect adds goaal to every agent found and keeps their other settings', async t => {
  const { run, command, files, home } = await setup(t);
  assert.equal(command.args.at(-1), 'mcp');
  for (const file of [files.desktop, files.cursor, files.codex, files.gemini]) await mkdir(dirname(file), { recursive: true });
  await writeFile(files.code, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' }, goaal: { command: 'node', args: ['/old/server/mcp.js'] } } }));
  await writeFile(files.codex, 'model = "o"\n\n[mcp_servers.goaal]\ncommand = "old"\n\n[mcp_servers.goaal.env]\nA = "1"\n\n[mcp_servers.other]\ncommand = "z"\n');
  await writeFile(files.gemini, JSON.stringify({ theme: 'light' }));

  assert.equal((await run(['connect'])).code, 0);
  const code = await json(files.code);
  assert.equal(code.theme, 'dark');
  assert.deepEqual(code.mcpServers, { other: { command: 'x' }, goaal: command });
  assert.deepEqual((await json(files.desktop)).mcpServers.goaal, command);
  assert.deepEqual((await json(files.cursor)).mcpServers.goaal, command);
  const quoted = `command = ${JSON.stringify(command.command)}\nargs = ${JSON.stringify(command.args)}\n`;
  assert.equal(await readFile(files.codex, 'utf8'), `model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n\n[mcp_servers.goaal]\n${quoted}`);
  const claudeSettings = join(home, '.claude', 'settings.json');
  const cursorHooks = join(home, '.cursor', 'hooks.json');
  const codexHooks = join(home, '.codex', 'hooks.json');
  assert.match((await json(claudeSettings)).hooks.Stop[0].hooks[0].command, /hook stop$/);
  assert.match((await json(cursorHooks)).hooks.stop[0].command, /hook stop --client cursor$/);
  assert.equal((await json(cursorHooks)).hooks.stop[0].loop_limit, 1);
  assert.match((await json(codexHooks)).hooks.Stop[0].hooks[0].command, /hook stop --client codex$/);
  const geminiSettings = await json(files.gemini);
  assert.equal(geminiSettings.theme, 'light');
  assert.deepEqual(geminiSettings.mcpServers.goaal, command);
  assert.match(geminiSettings.hooks.AfterAgent[0].hooks[0].command, /hook stop --client gemini$/);

  // Stop hooks fail open cleanly when no task is claimed.
  const quiet = await run(['hook', 'stop']);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.out.trim(), '');
  const quietCursor = await run(['hook', 'stop', '--client', 'cursor']);
  assert.equal(quietCursor.code, 0);
  assert.equal(quietCursor.out.trim(), '{}');
  const quietGemini = await run(['hook', 'stop', '--client', 'gemini']);
  assert.equal(quietGemini.code, 0);
  assert.equal(quietGemini.out.trim(), '');

  assert.equal((await run(['disconnect'])).code, 0);
  assert.deepEqual((await json(files.code)).mcpServers, { other: { command: 'x' } });
  assert.equal((await json(files.cursor)).mcpServers?.goaal, undefined);
  assert.equal((await json(claudeSettings)).hooks, undefined);
  assert.equal((await json(cursorHooks)).hooks, undefined);
  assert.equal((await json(codexHooks)).hooks, undefined);
  assert.equal((await json(files.gemini)).mcpServers?.goaal, undefined);
  assert.equal((await json(files.gemini)).hooks, undefined);
  assert.equal((await json(files.gemini)).theme, 'light');
  assert.equal(await readFile(files.codex, 'utf8'), 'model = "o"\n\n[mcp_servers.other]\ncommand = "z"\n');
});

test('goaal CLI tracks started tasks for hook stop and finishes without repeating agent/claim IDs', async t => {
  const one = goaal(t, { name: 'cli-work-hook' });
  const { rootId } = await one.cli<{ rootId: string }>('goal', 'create', 'CLI hook goal');
  const { added } = await one.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Ship CLI fix', '--parent', rootId);

  // Start via CLI -> hook stop emits the right dialect for Claude, Cursor, Codex, and Gemini.
  await one.cli('task', 'start', added.shortId, '--provider', 'claude-code', '--name', 'Claude');
  const blocked = await one.run(['hook', 'stop']);
  assert.equal(blocked.code, 0);
  const decision = JSON.parse(blocked.out);
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, new RegExp(added.shortId));

  // Another agent in the same folder is free to stop: this is not its task.
  const askCursor = () => one.run(['hook', 'stop', '--client', 'cursor'], { stdin: JSON.stringify({ workspace_roots: [one.home], loop_count: 0 }) });
  assert.equal((await askCursor()).out.trim(), '{}');
  assert.equal((await one.run(['hook', 'stop', '--client', 'gemini'])).code, 0);
  const own: Record<string, string> = {};
  for (const agent of ['cursor', 'gemini']) {
    const { added: task } = await one.cli<{ added: { shortId: string } }>('task', 'add', `Work of ${agent}`, '--parent', rootId);
    await one.cli('task', 'start', task.shortId, '--provider', agent, '--name', agent);
    own[agent] = task.shortId;
  }

  const cursorBlocked = await askCursor();
  assert.equal(cursorBlocked.code, 0);
  assert.match(JSON.parse(cursorBlocked.out).followup_message, new RegExp(own.cursor!));
  assert.doesNotMatch(cursorBlocked.out, new RegExp(`${added.shortId}\\b`));
  // Cursor loop_count > 0 fails open with {}.
  const cursorLoop = await one.run(['hook', 'stop', '--client', 'cursor'], { stdin: JSON.stringify({ workspace_roots: [one.home], loop_count: 1 }) });
  assert.equal(cursorLoop.code, 0);
  assert.equal(cursorLoop.out.trim(), '{}');

  const geminiBlocked = await one.run(['hook', 'stop', '--client', 'gemini']);
  assert.equal(geminiBlocked.code, 2);
  assert.match(geminiBlocked.err, new RegExp(own.gemini!));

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

test('goaal mcp auto-releases unfinished claims on stdio EOF and piggybacks drift reminders', async t => {
  const one = goaal(t, { name: 'mcp-drift-eof', agent: 'Cursor' });
  const { tabId, rootId } = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: 'Drift goal' });
  const { added: taskA } = await one.tool<{ added: { id: string; shortId: string } }>('add_task', { title: 'Build auth', parentId: rootId });
  const { added: taskB } = await one.tool<{ added: { id: string; shortId: string } }>('add_task', { title: 'Build billing', parentId: rootId });

  const client = await one.mcp();
  await client.call('claim_task', { taskId: taskA.shortId, providerHandle: 'cursor', agentName: 'Cursor' });
  await client.call('save_progress', { taskId: taskA.shortId, summary: 'OAuth wired', nextStep: 'Add refresh token' });

  // Reading the same goal right after claiming stays clean (no reminder noise).
  const sameGoal = await client.call('get_goal_map', { tabId });
  assert.equal(sameGoal.result!.content.some(part => part.text.startsWith('Reminder:')), false);

  // Claiming a second task while holding taskA piggybacks a 1-line reminder without changing structuredContent.
  const secondClaim = await client.call('claim_task', { taskId: taskB.shortId, providerHandle: 'cursor', agentName: 'Cursor' });
  const reminderPart = secondClaim.result!.content.find(part => part.text.startsWith('Reminder:'));
  assert.ok(reminderPart, 'expected drift reminder when claiming a second task');
  assert.match(reminderPart.text, new RegExp(taskA.shortId));
  assert.equal(secondClaim.result!.structuredContent.task.taskId, taskB.id);

  // Finish taskB cleanly, leave taskA open, then close the MCP stdio pipe (EOF).
  await client.call('finish_task', { taskId: taskB.shortId, summary: 'Billing done' });
  await client.close();

  // After EOF, taskA should have been auto-released back to ready with its saved progress intact.
  const workA = await one.cli<{ status: string; workingNow: string | null; progress: { summary: string; nextStep: string } }>('task', 'work', taskA.shortId);
  assert.equal(workA.status, 'ready');
  assert.equal(workA.workingNow, null);
  assert.match(workA.progress.summary, /OAuth wired/);
  assert.match(workA.progress.summary, /Agent session ended/);
  assert.equal(workA.progress.nextStep, 'Add refresh token');
});

test('an agent is reminded of its own tasks only, not of those of another session of the same app', async t => {
  const one = goaal(t, { name: 'two-sessions', agent: 'claude-code' });
  // The same goals, and another `goaal mcp`.
  const other = goaal(t, { name: 'two-sessions-b', agent: 'claude-code', directory: one.directory, app: 'the server of the first' });
  const { rootId } = await one.tool<{ rootId: string }>('create_goal', { title: 'Two sessions' });
  const add = async (title: string) => (await one.tool<{ added: { id: string; shortId: string } }>('add_task', { title, parentId: rootId })).added;
  const [first, second, third] = [await add('First'), await add('Second'), await add('Third')];
  const me = { providerHandle: 'claude-code', agentName: 'Claude Code' };
  const claim = async (by: typeof one, taskId: string) => {
    const { result } = await (await by.mcp()).call('claim_task', { taskId, ...me });
    assert.ok(!result!.isError, result!.content[0]!.text);
    return { reminder: result!.content.find(part => part.text.startsWith('Reminder:'))?.text, agentId: result!.structuredContent.agentId as string };
  };
  const a = await claim(one, first.id);
  const b = await claim(other, second.id);
  assert.equal(b.reminder, undefined, 'the first task is not its own');
  assert.notEqual(a.agentId, b.agentId);
  const own = (await claim(other, third.id)).reminder!;
  assert.match(own, new RegExp(`${second.shortId}\\b`));
  assert.doesNotMatch(own, new RegExp(`${first.shortId}\\b`));
  // By its agent ID too, such as after it was started again.
  const { result } = await (await other.mcp()).call('claim_task', { taskId: (await add('Fourth')).id, ...me, agentId: a.agentId });
  assert.match(result!.content[0]!.text, /agentId|Join|Reminder/);
});

test('an edit by anyone keeps a claim going, but the goaal command does not bring back one that ended', async t => {
  const one = goaal(t, { name: 'claim-edits', agent: 'claude-code' });
  const { rootId } = await one.tool<{ rootId: string }>('create_goal', { title: 'Claims' });
  const { added: task } = await one.tool<{ added: { id: string } }>('add_task', { title: 'Long work', parentId: rootId });
  await one.tool('set_notes', { nodeId: task.id, notes: '- [ ] one\n- [ ] two' });
  await one.tool('claim_task', { taskId: task.id, providerHandle: 'claude-code', agentName: 'Claude Code' });
  const workingNow = async () => (await one.cli<{ workingNow: string | null }>('task', 'work', task.id)).workingNow;
  one.wait(10 * 60);
  await one.cli('task', 'note', 'check', task.id, '1');
  one.wait(10 * 60);
  assert.equal(await workingNow(), 'Claude Code', 'the edit renewed it');
  one.wait(10 * 60);
  assert.equal(await workingNow(), null);
  await one.cli('task', 'note', 'check', task.id, '2');
  assert.equal(await workingNow(), null, 'it ended, and someone at a terminal is not the agent');
  await one.tool('check_note', { nodeId: task.id, item: 2, done: false });
  assert.equal(await workingNow(), 'Claude Code');
});
