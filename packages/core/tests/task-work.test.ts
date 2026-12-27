// Work on tasks without a chat: claiming, progress, handing on, finishing, and what stays private.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from './old-goals.ts';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { toWire } from '../src/models/chat-shared.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { goalWork } from '../src/models/chat-history.ts';
import { callWorkTool } from '../src/tools/work-tools.ts';
import type { GoalNode } from '../src/shared/types.ts';

interface Work {
  agentId: string; claim?: { id: string; expiresAt: string }; status: string; workingNow: string | null; assignedTo: string | null;
  task: { state: string; taskId: string }; progress: { summary: string; nextStep: string | null; completedSteps: string[]; blockers: string[] };
  chat: { unreadCount: number; latestMessageId: string } | null; notes: string; claimExpired?: boolean; needs: string[]; nextAgent: string | null; stillOpen?: string[];
}
const cli = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
const MAX = { providerHandle: 'claude', agentName: 'max' };
const NEON = { providerHandle: 'codex', agentName: 'neon' };

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-work-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.parse('2027-01-01T10:00:00Z');
  const chats = createChatRepository(directory, { now: () => time });
  const goal = (name: string, args: Record<string, unknown>) => callGoalTool(chats.workspace, name, args) as Promise<Record<string, unknown> & { tabId: string; added: GoalNode }>;
  const { tabId } = await goal('create_goal', { title: 'Work' });
  const add = async (title: string, more: Record<string, unknown> = {}) => (await goal('add_task', { tabId, title, ...more })).added.id;
  const work = (name: string, args: Record<string, unknown>) => callWorkTool(chats, name, args) as unknown as Promise<Work>;
  const chat = (name: string, args: Record<string, unknown>) => callChatTool(chats, `goaal_chat_${name}`, args) as Promise<any>;
  const claim = async (taskId: string, who = MAX) => {
    const claimed = await work('claim_task', { taskId, ...who });
    return { claimed, mine: { taskId, agentId: claimed.agentId, claimId: claimed.claim!.id } };
  };
  return { directory, chats, tabId, goal, add, work, chat, claim, wait: (seconds: number) => { time += seconds * 1000; } };
}

test('an agent starts, hands off and finishes a task that has no chat', async t => {
  const { tabId, directory, goal, add, work, chat, claim } = await setup(t);
  const taskId = await add('Write the page', { notes: 'Keep it short.' });
  assert.equal((await work('get_task_work', { taskId })).status, 'not_started');
  const { claimed, mine } = await claim(taskId);
  assert.deepEqual([claimed.status, claimed.workingNow, claimed.assignedTo, claimed.chat, claimed.notes], ['in_progress', 'max', null, null, 'Keep it short.']);
  await work('save_progress', { ...mine, summary: 'Draft done.', completedSteps: ['Draft'], nextStep: 'Check the links.' });
  await work('hand_off_task', { ...mine, summary: 'Links checked.', nextStep: 'Publish it.', needs: ['browser'], nextAgent: '@neon' });

  await assert.rejects(work('claim_task', { taskId, ...NEON }), /needs skills you did not list: browser/);
  const next = await work('claim_task', { taskId, ...NEON, skills: ['browser'] });
  assert.deepEqual([next.progress.nextStep, next.progress.completedSteps], ['Publish it.', ['Draft']]);
  const done = await work('finish_task', { taskId, agentId: next.agentId, claimId: next.claim!.id, summary: 'Published.' });
  assert.deepEqual([done.status, done.workingNow, done.task.state, done.claim], ['done', null, 'complete', undefined]);
  await assert.rejects(work('claim_task', { taskId, ...MAX }), /already complete/);

  // No chat was made on the way, and the task says who worked on it.
  assert.deepEqual((await chat('list_threads', {})).threads, []);
  assert.deepEqual(sql(directory, 'SELECT count(*) AS count FROM messages'), [{ count: 0 }]);
  const { goal: map } = await goal('get_goal_map', { tabId }) as unknown as { goal: { tree: GoalNode } };
  assert.match(JSON.stringify(map ?? await goal('get_goal_map', { tabId })), /max.*neon|neon.*max/);
});

test('two agents cannot claim the same task, also when they ask at the same moment from different processes', async t => {
  const { directory, add } = await setup(t);
  const taskId = await add('Only one');
  const run = promisify(execFile);
  const tries = await Promise.allSettled(['a', 'b', 'c', 'd', 'e', 'f'].map(name =>
    run(process.execPath, [cli, 'task', 'start', taskId, '--provider', 'claude', '--name', name], { env: { ...process.env, GOAAL_DATA_DIR: directory } })));
  assert.equal(tries.filter(item => item.status === 'fulfilled').length, 1);
  for (const item of tries) if (item.status === 'rejected') assert.match(String(item.reason), /cannot be claimed: in_progress/);
});

test('the database refuses a second claim on a task, whatever the code around it does', async t => {
  const { directory, tabId, chats, add, claim } = await setup(t);
  const taskId = await add('Only one');
  await claim(taskId);
  assert.throws(() => sql(directory, "INSERT INTO claims VALUES (?, ?, 'other', 'codex:neon:1', 'now', 'later')", tabId, taskId), /UNIQUE/);
  // A save made from an older read is refused as a whole.
  const tables = chats.workspace.tables()!.chats;
  const old = tables.read(tabId);
  const stale = structuredClone(old);
  old.threads[0].title = 'First';
  tables.save(old);
  stale.threads[0].title = 'Second';
  assert.throws(() => tables.save(stale), /changed by another Goaal process/);
  assert.equal(tables.read(tabId).threads[0].title, 'First');
});

test('a claim ends after 120 seconds, and only then another agent takes over', async t => {
  const { add, work, claim, wait } = await setup(t);
  const taskId = await add('Long work');
  const { mine } = await claim(taskId);
  wait(100);
  await work('renew_claim', mine);
  wait(100);
  await assert.rejects(work('claim_task', { taskId, ...NEON }), /cannot be claimed/);
  wait(21);
  const seen = await work('get_task_work', { taskId });
  assert.deepEqual([seen.workingNow, seen.claimExpired], [null, true]);
  assert.equal((await claim(taskId, NEON)).claimed.workingNow, 'neon');
  await assert.rejects(work('save_progress', { ...mine, summary: 'Late.', nextStep: 'More.' }), /current lease/);
});

test('an assignment decides who may start, and starting assigns nothing', async t => {
  const { goal, add, work, claim } = await setup(t);
  const forMax = await add('For max', { assignee: 'agent:claude:max' });
  await assert.rejects(work('claim_task', { taskId: forMax, ...NEON }), /assigned to max/i);
  await claim(forMax);
  const forPerson = await add('For a person');
  await goal('assign_task', { nodeId: forPerson, assignee: 'person:Sam' });
  await assert.rejects(work('claim_task', { taskId: forPerson, ...MAX }), /assigned to Sam/);
  const { claimed } = await claim(await add('For nobody'), NEON);
  assert.equal(claimed.assignedTo, null);
});

test('finishing needs every checkbox and subtask; with a review step the user decides', async t => {
  const { tabId, goal, add, work, claim } = await setup(t);
  const taskId = await add('Parts', { notes: '- [ ] One' });
  const child = await add('Part two', { parentId: taskId });
  const { mine } = await claim(taskId);
  await assert.rejects(work('finish_task', { ...mine, summary: 'Done.' }), /1 open checkbox; open subtasks: "Part two"/);
  await goal('set_review_step', { tabId, on: true });
  const done = await work('finish_task', { ...mine, summary: 'Done.' });
  assert.deepEqual([done.task.state, done.stillOpen?.length], ['review', 2]);
  await assert.rejects(work('claim_task', { taskId, ...MAX }), /in Review/);
  assert.ok(child);
});

test('the user can pause, reopen and cancel work', async t => {
  const { add, work, claim } = await setup(t);
  const taskId = await add('Stop and go');
  await assert.rejects(work('set_work_status', { taskId, status: 'ready', reason: 'Go' }), /Nobody has started/);
  const { mine } = await claim(taskId);
  await work('set_work_status', { taskId, status: 'paused', reason: 'Wait' });
  await assert.rejects(work('save_progress', { ...mine, summary: 'x', nextStep: 'y' }), /current lease/);
  await assert.rejects(work('claim_task', { taskId, ...MAX }), /cannot be claimed: paused/);
  await work('set_work_status', { taskId, status: 'cancelled', reason: 'No longer needed' });
  assert.equal((await work('set_work_status', { taskId, status: 'ready', reason: 'Needed after all' })).status, 'ready');
  await claim(taskId, NEON);
});

test('task tools and chat tools share one claim, and the chat hears about the work', async t => {
  const { add, work, chat, claim } = await setup(t);
  const taskId = await add('Both');
  const { mine } = await claim(taskId);
  // A chat added to running work changes nothing about the work.
  const made = await chat('create_thread', { taskId, userId: 'user', request: 'Do it well.', acceptanceCriteria: ['It works'] });
  assert.deepEqual([made.thread.status, made.thread.lease.id, made.unreadCount], ['in_progress', mine.claimId, 1]);
  await assert.rejects(chat('claim_task', { taskId, expectedRevision: made.revision, ...NEON }), /cannot be claimed/);
  assert.equal((await work('save_progress', { ...mine, summary: 'Half.', nextStep: 'Rest.' })).chat!.unreadCount, 2);
  const checks = [{ name: 'It works', command: null, result: 'passed', evidence: 'Tried it.' }];
  await assert.rejects(work('finish_task', { ...mine, summary: 'All.', checks }), /Unread user messages/);
  const { chat: seen } = await work('get_task_work', { taskId });
  await assert.rejects(work('finish_task', { ...mine, summary: 'All.', checks: [], readMessageId: seen!.latestMessageId }), /acceptance criterion/);
  assert.equal((await work('finish_task', { ...mine, summary: 'All.', checks, readMessageId: seen!.latestMessageId })).status, 'done');
  const { thread } = await chat('get_thread', { taskId });
  assert.deepEqual(thread.messages.map((message: { type: string }) => message.type), ['request', 'progress', 'completion']);
});

test('chat tools say what to do when a task has no chat', async t => {
  const { add, chat, claim } = await setup(t);
  const taskId = await add('Quiet');
  await claim(taskId);
  await assert.rejects(chat('get_thread', { taskId }), /no chat yet/);
  await assert.rejects(chat('join', { taskId, ...NEON }), /no chat yet/);
});

test('the inbox offers assigned tasks and work that was handed on', async t => {
  const { tabId, add, work, chat, claim } = await setup(t);
  const { agentId } = await chat('on_call', { action: 'start', goalId: tabId, ...NEON });
  const mine = await add('Mine', { assignee: 'agent:codex:neon' });
  const passed = await add('Passed on');
  const other = await claim(passed);
  await work('hand_off_task', { ...other.mine, summary: 'Half.', nextStep: 'Rest.', nextAgent: 'neon' });
  const news = await chat('inbox', { agentId });
  assert.deepEqual(news.assignedTasks.map((item: { taskId: string }) => item.taskId), [mine]);
  assert.deepEqual(news.readyTasks.map((item: { taskId: string }) => item.taskId), [passed]);
});

test('work details stay on this computer: not in shared chats, not in exports', async t => {
  const { directory, chats, tabId, goal, add, work, chat, claim } = await setup(t);
  const quiet = await add('Quiet');
  const talked = await add('Talked about');
  const context = { projectRoot: '/Users/secret/project', branch: 'secret-branch' };
  const first = await claim(quiet);
  await work('save_progress', { ...first.mine, summary: 'secret summary', nextStep: 'secret step', context });
  await chat('create_thread', { taskId: talked, userId: 'user', request: 'Please do.', acceptanceCriteria: ['Done'] });
  const second = await claim(talked);
  await work('save_progress', { ...second.mine, summary: 'Said in chat.', nextStep: 'secret step', decisions: ['secret decision'], context });
  const wire = toWire(await chats.readGoal(tabId), await chats.readGoalShared(tabId), { id: 'me', name: 'Me' }, null);
  assert.deepEqual(wire.list.map(item => item.taskId), [talked]);
  const outside = JSON.stringify([wire, await goal('export_workspace', {}), await goal('get_goal_map', { tabId })]);
  for (const text of ['secret', first.mine.claimId, second.mine.claimId, 'lease_']) assert.ok(!outside.includes(text), text);

  // In a shared goal another member may have added the task.
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId }] }));
  const theirs = await add('From someone');
  await assert.rejects(work('claim_task', { taskId: theirs, ...MAX }), /Ask your own user first/);
  assert.equal((await work('claim_task', { taskId: theirs, ...MAX, userAgreed: true })).status, 'in_progress');
});

test('the app sees who works on each task, and when an agent stopped', async t => {
  const { chats, tabId, add, work, claim, wait } = await setup(t);
  const [active, handed, finished] = [await add('Active'), await add('Handed on'), await add('Finished')];
  const [, second, third] = [await claim(active), await claim(handed, NEON), await claim(finished)];
  await work('hand_off_task', { ...second.mine, summary: 'Half.', nextStep: 'Rest.', status: 'blocked', blockers: ['No key'] });
  await work('finish_task', { ...third.mine, summary: 'Done.' });
  assert.deepEqual(await goalWork(chats, tabId), [
    { taskId: active, status: 'in_progress', agent: 'max', active: true }, { taskId: handed, status: 'blocked', agent: null, active: false },
  ]);
  wait(121);
  assert.equal((await goalWork(chats, tabId))[0].active, false);
});
