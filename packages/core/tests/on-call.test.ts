// Agents keep work moving while the user is away: skills, task needs, on-call lists and the inbox.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { writeOldChats, writeOldGoals } from './old-goals.ts';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { createAppHandler, type AppHandler } from '../src/local/app-server.ts';
import { ON_CALL_LIMITS } from '../src/models/chat-team.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import type { ChatHistory, GoalNode } from '../src/shared/types.ts';

const MINUTE = 60_000;

interface State {
  revision: number;
  agentId?: string;
  thread: ChatThread;
  checkpointDraft: ChatCheckpoint;
  latestMessageId: string;
  needs: string[];
  nextAgent: string | null;
  missingSkills: string[];
}
interface Inbox {
  nothingNew?: boolean;
  leave?: boolean;
  note: string;
  readyTasks?: { taskId: string; revision: number; needs: string[]; nextAgent: string | null }[];
  handoffs?: { taskId: string; body: string }[];
  mentions?: { taskId: string; body: string; messageId: string }[];
}
interface OnCallStart { agentId: string; onCall: { stale: boolean; endsAt: string }; note: string }

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-on-call-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.parse('2026-12-21T09:00:00.000Z');
  const clock = { advance: (minutes: number) => { time += minutes * MINUTE; } };
  const repository = createChatRepository(directory, { now: () => time });
  const goal = await callGoalTool(repository.workspace, 'create_goal', { title: 'Team goal' }) as { tabId: string };
  const addTask = async (title: string) => (await callGoalTool(repository.workspace, 'add_task', { tabId: goal.tabId, title }) as { added: GoalNode }).added;
  const call = async <T = State>(name: string, args: Record<string, unknown> = {}) => await callChatTool(repository, `goaal_chat_${name}`, args) as unknown as T;
  const create = async (title: string, needs?: string[]) => {
    const task = await addTask(title);
    await call('create_thread', { taskId: task.id, userId: 'user', request: `Please ${title}.`, acceptanceCriteria: ['Task verified'], ...(needs ? { needs } : {}) });
    return task.id;
  };
  const onCall = (agentName: string, skills: string[], extra: Record<string, unknown> = {}) =>
    call<OnCallStart>('on_call', { action: 'start', goalId: goal.tabId, providerHandle: 'claude', agentName, skills, intervalMinutes: 10, ...extra });
  const inbox = (agentId: string) => call<Inbox>('inbox', { agentId });
  const checkpoint = (state: State, nextStep: string | null, passed = false): Partial<ChatCheckpoint> => ({
    ...state.checkpointDraft, throughMessageId: state.latestMessageId, summary: nextStep ? 'Code part done.' : 'All done.',
    nextStep, checks: passed ? [{ name: 'Task verified', command: null, result: 'passed', evidence: 'Checked by hand.' }] : [],
  });
  return { directory, repository, tabId: goal.tabId, clock, call, create, onCall, inbox, checkpoint };
}

test('A hands off; on-call B sees it in its inbox and claims it with no user message', async t => {
  const f = await fixture(t);
  const taskId = await f.create('build the screen', ['code']);
  const bob = await f.onCall('bob', ['vision', 'unity']);
  assert.match(bob.agentId, /^claude:bob:[0-9a-f]{8}$/);
  assert.match(bob.note, /Schedule:/);

  let state = await f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'amy', skills: ['code'] });
  const amy = state.agentId!;
  state = await f.call('release_task', {
    taskId, expectedRevision: state.revision, agentId: amy, leaseId: state.thread.lease!.id,
    checkpoint: f.checkpoint(state, 'Check the screen against the design.'), needs: ['vision'], nextAgent: '@bob',
  });
  assert.equal(state.thread.status, 'ready');
  assert.deepEqual(state.needs, ['vision']);
  assert.equal(state.nextAgent, 'bob');
  assert.deepEqual(state.missingSkills, []);
  assert.match(state.thread.messages.at(-1)!.body, /Next: @bob\. Needs: vision\./);

  f.clock.advance(10);
  const box = await f.inbox(bob.agentId);
  assert.equal(box.readyTasks?.[0].taskId, taskId);
  assert.equal(box.handoffs?.[0].taskId, taskId);
  assert.match(box.note, /signal to look, not permission/);
  // Amy can't do vision, and the task was handed to bob, so it is not offered to her.
  assert.equal((await f.inbox(amy)).readyTasks, undefined);

  state = await f.call('claim_task', { taskId, expectedRevision: box.readyTasks![0].revision, providerHandle: 'claude', agentName: 'bob', agentId: bob.agentId });
  assert.equal(state.thread.status, 'in_progress');
  assert.equal(state.thread.lease!.agentId, bob.agentId);
  assert.deepEqual(state.thread.messages.filter(message => message.author.kind === 'user').map(message => message.type), ['request']);
});

test('an agent without a needed skill cannot claim; a task nobody can do waits visibly', async t => {
  const f = await fixture(t);
  const taskId = await f.create('describe the photo', ['vision', 'writing']);
  let state = await f.call('get_thread', { taskId });
  assert.deepEqual(state.missingSkills, ['vision', 'writing']);
  const listed = await f.call<{ threads: { missingSkills: string[]; needs: string[] }[] }>('list_threads');
  assert.deepEqual(listed.threads[0].needs, ['vision', 'writing']);
  assert.deepEqual(listed.threads[0].missingSkills, ['vision', 'writing']);

  await assert.rejects(f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'codex', agentName: 'cody', skills: ['code', 'writing'] }),
    /needs skills you did not list: vision\. .*goaal_chat_set_skills/);
  await assert.rejects(f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'codex', agentName: 'cody' }), /vision, writing/);

  const joined = await f.call('join', { taskId, providerHandle: 'claude', agentName: 'vera', skills: ['vision'] });
  assert.deepEqual(joined.missingSkills, ['writing']);
  await assert.rejects(f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'vera', agentId: joined.agentId }), /writing/);
  await f.call('set_skills', { agentId: joined.agentId, skills: ['vision', 'writing', 'aws'] });
  state = await f.call('get_thread', { taskId });
  assert.deepEqual(state.missingSkills, []);
  state = await f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'vera', agentId: joined.agentId });
  assert.equal(state.thread.status, 'in_progress');
  await assert.rejects(f.call('create_thread', { taskId: 'x', userId: 'user', request: 'x', acceptanceCriteria: ['x'], needs: ['unity'] }), /Invalid option/);
});

test('a hand-off to a named agent is offered to others after the wait', async t => {
  const f = await fixture(t);
  const taskId = await f.create('fix the parser', ['code']);
  let state = await f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'amy', skills: ['code'] });
  state = await f.call('release_task', {
    taskId, expectedRevision: state.revision, agentId: state.agentId, leaseId: state.thread.lease!.id,
    checkpoint: f.checkpoint(state, 'Finish the parser.'), nextAgent: 'max',
  });
  const nova = await f.onCall('nova', ['code']);
  f.clock.advance(10);
  assert.equal((await f.inbox(nova.agentId)).readyTasks, undefined, 'reserved for max at first');
  f.clock.advance(60);
  assert.equal((await f.inbox(nova.agentId)).readyTasks?.[0].taskId, taskId, 'offered to others once max did not come');
});

test('skills given on claim also update the on-call entry', async t => {
  const f = await fixture(t);
  const taskId = await f.create('read the scans', ['vision']);
  const bob = await f.onCall('bob', ['code']);
  const state = await f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'bob', agentId: bob.agentId, skills: ['code', 'vision'] });
  assert.equal(state.thread.status, 'in_progress');
  f.clock.advance(10);
  await f.inbox(bob.agentId);
  const listed = await f.call<{ onCall: { agentId: string; skills: string[] }[] }>('on_call', { action: 'list', goalId: f.tabId });
  assert.deepEqual(listed.onCall.find(entry => entry.agentId === bob.agentId)?.skills, ['code', 'vision']);
});

test('a broken team.json from Goaal 1.4 or older does not block the chats, and stays in the backup', async t => {
  const f = await fixture(t);
  const taskId = await f.create('write the notes');
  const threads = await f.repository.readGoal(f.tabId);
  const tabs = (await f.repository.workspace.read()).workspace!.tabs;
  f.repository.workspace.close();
  await writeOldGoals(f.directory, tabs);
  await writeOldChats(join(f.directory, 'goals', f.tabId), f.tabId, threads);
  await writeFile(join(f.directory, 'goals', f.tabId, 'team.json'), '{ broken');
  const errors = t.mock.method(console, 'error', () => {});
  const state = await f.call('get_thread', { taskId });
  assert.match(String(errors.mock.calls[0].arguments[0]), /team\.json/);
  await f.call('append_message', { taskId, authorKind: 'user', authorId: 'user', clientRequestId: 'r1', body: 'Still here?' });
  await f.call('pause_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Stop for now.' });
  assert.equal((await f.call('get_thread', { taskId })).thread.status, 'paused');
  await f.onCall('bob', ['code']);
  const [backup] = (await readdir(join(f.directory, 'backups'))).filter(name => name.startsWith('before-'));
  assert.equal(await readFile(join(f.directory, 'backups', backup, 'goals', f.tabId, 'team.json'), 'utf8'), '{ broken');
});

test('two agents claim at once; only one wins', async t => {
  const f = await fixture(t);
  const taskId = await f.create('fix the bug', ['code']);
  const results = await Promise.allSettled(['amy', 'bob'].map(agentName =>
    f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName, skills: ['code'] })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(String((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason), /revision conflict/);
});

test('when the work is done, the inbox says nothing is left and both leave', async t => {
  const f = await fixture(t);
  const taskId = await f.create('ship it');
  const amy = await f.onCall('amy', ['code']);
  const bob = await f.onCall('bob', ['code']);
  let state = await f.call('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'bob', agentId: bob.agentId });
  await f.call('append_message', { taskId, authorKind: 'agent', authorId: bob.agentId, clientRequestId: 'hi', body: '@amy I took this one.' });
  state = await f.call('get_thread', { taskId });
  state = await f.call('complete_task', { taskId, expectedRevision: state.revision, agentId: bob.agentId, leaseId: state.thread.lease!.id, checkpoint: f.checkpoint(state, null, true) });
  assert.equal(state.thread.status, 'done');
  f.clock.advance(10);
  const mention = await f.inbox(amy.agentId);
  assert.equal(mention.mentions?.[0].body, '@amy I took this one.');
  assert.equal(mention.leave, undefined);

  f.clock.advance(10);
  for (const agent of [amy, bob]) {
    const box = await f.inbox(agent.agentId);
    assert.equal(box.nothingNew, true);
    assert.equal(box.leave, true);
    assert.match(box.note, /No open tasks are left\. Leave on-call/);
    assert.match(box.note, /signing off/);
    const left = await f.call<{ left: string[]; note: string }>('on_call', { action: 'leave', agentId: agent.agentId });
    assert.deepEqual(left.left, [f.tabId]);
    assert.match(left.note, /signing off/);
  }
  assert.deepEqual((await f.call<{ onCall: unknown[] }>('on_call', { action: 'list', goalId: f.tabId })).onCall, []);
  // Off call, the inbox still answers, looking back a day, but offers no work.
  const after = await f.inbox(amy.agentId);
  assert.equal(after.readyTasks, undefined);
  assert.equal(after.handoffs, undefined);
});

test('schedules always end: minimum gap, stale agents, end time, and empty checks', async t => {
  const f = await fixture(t);
  await f.create('needs a phone call', ['call']);
  await assert.rejects(f.onCall('amy', ['code'], { hours: ON_CALL_LIMITS.maxHours + 1 }), /too big/i);
  await assert.rejects(f.onCall('amy', ['code'], { intervalMinutes: 1 }), /too small/i);
  const amy = await f.onCall('amy', ['code'], { hours: 2 });
  assert.equal(Date.parse(amy.onCall.endsAt) - Date.parse('2026-12-21T09:00:00.000Z'), 2 * 3600_000);

  // The task needs a skill amy lacks, so every check is empty.
  f.clock.advance(5);
  assert.deepEqual(await f.inbox(amy.agentId), { nothingNew: true, note: 'Nothing new.' });
  f.clock.advance(1);
  const soon = await f.inbox(amy.agentId);
  assert.match(soon.note, /Checked too soon: wait at least 5 minutes/);
  const team = await f.repository.readGoalTeam(f.tabId);
  assert.equal(team.onCall[0].emptyChecks, 1, 'a check that came too soon is not counted');

  // Missing two intervals makes an agent stale, and it stops counting toward a task's skills.
  f.clock.advance(21);
  type Listed = { onCall: { stale: boolean; wakeMethod: string | null }[] };
  assert.equal((await f.call<Listed>('on_call', { action: 'list', goalId: f.tabId })).onCall[0].stale, true);
  for (let check = 2; check <= ON_CALL_LIMITS.emptyChecksBeforeLeave; check++) {
    const box = await f.inbox(amy.agentId);
    if (check < ON_CALL_LIMITS.emptyChecksBeforeLeave) assert.equal(box.leave, undefined, `check ${check}`);
    else {
      assert.equal(box.leave, true);
      assert.match(box.note, /Nothing new for 6 checks in a row\. Leave on-call/);
    }
    f.clock.advance(10);
  }
  assert.equal((await f.call<Listed>('on_call', { action: 'list', goalId: f.tabId })).onCall[0].stale, false);

  // At its end time the entry ends, and the agent is told so.
  f.clock.advance(120);
  assert.deepEqual((await f.call<Listed>('on_call', { action: 'list', goalId: f.tabId })).onCall, []);
  const ended = await f.inbox(amy.agentId);
  assert.equal(ended.leave, true);
  assert.match(ended.note, /on-call time ended/);
});

test('a user pause ends on-call for agents tied only to that task', async t => {
  const f = await fixture(t);
  const taskId = await f.create('watch the build');
  const other = await f.create('other work');
  await f.onCall('amy', ['code'], { taskId });
  await f.onCall('bob', ['code'], { taskId: other });
  await f.onCall('cat', ['code']);
  const state = await f.call('get_thread', { taskId });
  await f.call('pause_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Stop for now.' });
  type Listed = { onCall: { name: string }[] };
  assert.deepEqual((await f.call<Listed>('on_call', { action: 'list', goalId: f.tabId })).onCall.map(entry => entry.name), ['bob', 'cat']);
});

test('GET /api/chats shows needs, agents with skills, and the on-call list', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-on-call-api-'));
  const repository = createChatRepository(directory);
  let handler!: AppHandler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  handler = createAppHandler({ directory, port: (server.address() as AddressInfo).port });
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });
  const get = async () => await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chats?goalId=${tabId}`)).json() as ChatHistory;

  const { tabId } = await callGoalTool(repository.workspace, 'create_goal', { title: 'Api goal' }) as { tabId: string };
  const { added } = await callGoalTool(repository.workspace, 'add_task', { tabId, title: 'Look at it' }) as { added: GoalNode };
  await callChatTool(repository, 'goaal_chat_create_thread', { taskId: added.id, userId: 'user', request: 'Look.', acceptanceCriteria: ['Seen'], needs: ['vision', 'code'] });
  const before = await get();
  assert.deepEqual(before.onCall, []);
  assert.deepEqual(before.threads[0].missingSkills, ['vision', 'code']);
  const joined = await callChatTool(repository, 'goaal_chat_join', { taskId: added.id, providerHandle: 'claude', agentName: 'max', skills: ['code', 'unity'] }) as { agentId: string };
  await callChatTool(repository, 'goaal_chat_on_call', { action: 'start', goalId: tabId, providerHandle: 'gemini', agentName: 'eye', skills: ['vision'], wakeMethod: 'cron every 15 minutes' });

  const history = await get();
  assert.ok(history.revision > before.revision);
  const [thread] = history.threads;
  assert.deepEqual(thread.needs, ['vision', 'code']);
  assert.deepEqual(thread.missingSkills, []);
  assert.deepEqual(thread.agents, [{ id: joined.agentId, provider: 'claude', name: 'max', skills: ['code'], tags: ['unity'] }]);
  assert.equal(history.onCall!.length, 1);
  const entry = history.onCall![0];
  assert.deepEqual(Object.keys(entry).sort(), ['agentId', 'endsAt', 'intervalMinutes', 'lastCheckAt', 'name', 'provider', 'skills', 'stale', 'startedAt', 'wakeMethod']);
  assert.equal(entry.name, 'eye');
  assert.equal(entry.wakeMethod, 'cron every 15 minutes');
  assert.equal(entry.intervalMinutes, ON_CALL_LIMITS.defaultIntervalMinutes);
  assert.equal(entry.stale, false);
  assert.equal(entry.lastCheckAt, null);
  assert.ok(!JSON.stringify(history).includes(directory));
});

test('the CLI sets needs, goes on call, checks the inbox and leaves', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const f = await fixture(t);
  const env = { ...process.env, GOAAL_DATA_DIR: f.directory, GOAAL_APP_SERVER: '0' };
  const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
  const cli = async <T>(...args: string[]): Promise<T> => JSON.parse((await promisify(execFile)(process.execPath, [cliPath, ...args], { env, cwd: tmpdir() })).stdout);
  const task = await callGoalTool(f.repository.workspace, 'add_task', { tabId: f.tabId, title: 'Draw it' }) as { added: GoalNode };
  const created = await cli<State>('chat', 'create', task.added.id, '--request', 'Draw it.', '--accept', 'Drawn', '--needs', 'image,code');
  assert.deepEqual(created.needs, ['image', 'code']);
  const started = await cli<OnCallStart>('chat', 'on-call', 'start', '--goal', f.tabId, '--provider', 'claude', '--name', 'max', '--skills', 'image,code,unity', '--every', '10', '--hours', '2', '--wake', 'goaal events --once');
  const box = await cli<Inbox>('chat', 'inbox', '--agent', started.agentId);
  assert.equal(box.readyTasks?.[0].taskId, task.added.id);
  const listed = await cli<{ onCall: { name: string; wakeMethod: string; skills: string[] }[] }>('chat', 'on-call', 'list', '--goal', f.tabId);
  assert.deepEqual(listed.onCall.map(entry => [entry.name, entry.wakeMethod, entry.skills]), [['max', 'goaal events --once', ['code', 'image']]]);
  const left = await cli<{ left: string[] }>('chat', 'on-call', 'leave', '--agent', started.agentId);
  assert.deepEqual(left.left, [f.tabId]);
});

test('the protocol teaches agents to agree schedules, wait for ticks, and sign off', async () => {
  const protocol = JSON.parse(await readFile(new URL('../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  const teamwork = JSON.stringify(protocol.teamwork);
  for (const rule of [/signal to look, not permission/, /goaal_chat_on_call with action list/, /@mention the next agent/, /type decision that start with \\"Schedule:\\"/, /goaal events --once/, /signing off/]) assert.match(teamwork, rule);
  for (const name of ['set_skills', 'on_call', 'inbox']) assert.ok(protocol.interfaces.operations.includes(name), name);
});
