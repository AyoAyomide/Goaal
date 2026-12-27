import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chatRows, sql } from './old-goals.ts';
import { readChatHistory } from '../src/models/chat-history.ts';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { CLAIM_SECONDS } from '../src/models/task-work.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import type { ChatCheckpoint, ChatMessage, ChatThread } from '../src/models/chat-schema.ts';
import { parseAgentId } from '../src/shared/agent-identity.ts';
import type { GoalNode } from '../src/shared/types.ts';

// The chat view returned by the chat tools, the CLI, and MCP (fields present depend on the call).
interface ChatState {
  revision: number;
  thread: ChatThread;
  task: { exists: boolean; node: GoalNode };
  leaseExpired: boolean;
  unreadMessages: ChatMessage[];
  unreadCount: number;
  moreUnread: boolean;
  nextBeforeMessageId: string | null;
  checkpointDraft: ChatCheckpoint;
  message: ChatMessage;
  replayed?: boolean;
  agentId: string;
  reminder?: string;
  pendingReplies: { id: string; type: string; mentioned: boolean }[];
}

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
const mcpPath = fileURLToPath(new URL('../../cli/bin/mcp.ts', import.meta.url));

async function fixture(t: TestContext, clock?: () => number) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-chats-'));
  const env = { ...process.env, GOAAL_DATA_DIR: directory, GOAAL_APP_SERVER: '0' };
  const repository = createChatRepository(directory, clock ? { now: clock } : {});
  const cli = async <T = ChatState>(...args: (string | number)[]): Promise<T> => JSON.parse((await exec(process.execPath, [cliPath, ...args.map(String)], { env, cwd: tmpdir() })).stdout);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const goal = await callGoalTool(repository.workspace, 'create_goal', { title: 'Chat goal' }) as { tabId: string };
  const { added } = await callGoalTool(repository.workspace, 'add_task', { tabId: goal.tabId, title: 'Task for agents' }) as { added: GoalNode };
  const call = async (name: string, args: Record<string, unknown> = {}) => await callChatTool(repository, `goaal_chat_${name}`, args) as unknown as ChatState;
  const create = () => call('create_thread', { taskId: added.id, userId: 'user', request: 'Finish the assigned task.', acceptanceCriteria: ['Task verified'] });
  return { directory, env, repository, goalId: goal.tabId, cli, call, create, taskId: added.id };
}

async function connect(t: TestContext, env: Record<string, string>, name: string) {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath], env, stderr: 'pipe', cwd: tmpdir() }));
  t.after(() => client.close());
  return client;
}

function owner(state: ChatState, agentId = state.thread.lease!.agentId) {
  return { taskId: state.thread.taskId, expectedRevision: state.revision, agentId, leaseId: state.thread.lease?.id };
}

test('CLI agent hands off complete context to a fresh MCP agent, which resumes and finishes', async t => {
  const { directory, env, cli, taskId } = await fixture(t);
  assert.deepEqual(await cli('chat', 'list'), { threads: [] });
  let state = await cli('chat', 'create', taskId, '--request', 'Finish the assigned task.', '--accept', 'Task verified', '--constraint', 'Keep existing data.');
  assert.equal(state.thread.request.constraints[0], 'Keep existing data.');
  state = await cli('chat', 'start', taskId, '--provider', 'claude', '--name', 'max', '--revision', state.revision);
  const { id: oldLease, agentId: oldAgent } = state.thread.lease!;
  assert.match(oldAgent, /^claude:max:[0-9a-f]{8}$/);
  const message = await cli('chat', 'send', taskId, '--agent', oldAgent, '--text', 'Found the implementation; preparing a change.', '--request-id', 'progress-a');
  assert.equal(message.message.author.id, oldAgent);
  const checkpoint = { ...message.checkpointDraft, summary: 'Implementation located. Patch is ready for review.', completedSteps: ['Located implementation.'], nextStep: 'Review the patch and run the task check.', decisions: ['Preserve existing data.'], artifacts: [{ path: 'src/example.js', description: 'Example task artifact for this isolated test.' }] };
  const checkpointPath = join(directory, 'handoff.json');
  await writeFile(checkpointPath, JSON.stringify(checkpoint));
  state = await cli('chat', 'handoff', taskId, '--agent', oldAgent, '--lease', oldLease, '--revision', message.revision, '--file', checkpointPath);
  assert.equal(state.thread.status, 'ready');
  assert.equal(state.thread.lease, null);
  assert.equal(state.thread.checkpoint.nextStep, checkpoint.nextStep);

  const client = await connect(t, env, 'fresh-agent-b');
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name: `goaal_chat_${name}`, arguments: args });
    assert.notEqual(response.isError, true, (response.content as { text?: string }[] | undefined)?.[0]?.text);
    return response.structuredContent as ChatState;
  };
  const listed = await client.listTools();
  assert.equal(listed.tools.filter(tool => tool.name.startsWith('goaal_chat_')).length, 18);
  state = await invoke('get_thread', { taskId });
  assert.equal(state.thread.checkpoint.artifacts[0].path, 'src/example.js');
  assert.equal(state.thread.messages.at(-1)!.type, 'handoff');
  state = await invoke('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-b' });
  assert.equal(state.thread.checkpoint.summary, checkpoint.summary);
  assert.match(state.thread.lease!.agentId, /^claude:agent-b:/);
  assert.notEqual(state.thread.lease!.id, oldLease);
  assert.equal(state.task.node.id, taskId);
  await assert.rejects(cli('chat', 'renew', taskId, '--agent', oldAgent, '--lease', oldLease, '--revision', state.revision), /You need a current lease/);
  state = await invoke('renew_claim', owner(state));
  const completion = { ...state.checkpointDraft, summary: 'Reviewed and verified the work.', nextStep: null, checks: [{ name: 'Task verified', command: null, result: 'passed', evidence: 'Verified the expected output in this isolated fixture.' }] };
  state = await invoke('complete_task', { ...owner(state), checkpoint: completion });
  assert.equal(state.thread.status, 'done');
  assert.equal(state.thread.lease, null);
  assert.equal(state.thread.messages.at(-1)!.type, 'completion');
  for (const message of state.thread.messages.slice(1).filter(post => post.clientRequestId !== 'progress-a')) {
    assert.equal(message.replyTo, state.thread.request.messageId, message.type);
  }
  assert.equal((await cli('chat', 'show', taskId)).thread.checkpoint.summary, completion.summary);
  assert.equal(state.task.node.completed, false, 'Chat completion must not silently toggle task descendants');
});

test('competing CLI claims have one winner; messages deduplicate and reject stale or changed retries', async t => {
  const { cli, call, create, taskId, directory } = await fixture(t);
  let state = await create();
  const claims = await Promise.allSettled(['agent-a', 'agent-b'].map(agent => cli('chat', 'resume', taskId, '--provider', 'claude', '--name', agent, '--revision', state.revision)));
  assert.equal(claims.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(claims.find((result): result is PromiseRejectedResult => result.status === 'rejected')!.reason.message, /revision conflict|cannot be claimed/);
  state = claims.find((result): result is PromiseFulfilledResult<ChatState> => result.status === 'fulfilled')!.value;
  const args = { taskId, authorId: 'user', authorKind: 'user', clientRequestId: 'user-question-1', type: 'question', body: 'Can you also check the saved output?' };
  const sent = await call('append_message', args);
  const beforeReplay = chatRows(directory);
  const replay = await call('append_message', args);
  assert.equal(replay.replayed, true);
  assert.equal(replay.message.id, sent.message.id);
  assert.equal(replay.revision, sent.revision);
  assert.equal(chatRows(directory), beforeReplay);
  await assert.rejects(call('append_message', { ...args, body: 'Changed content.' }), /different message content/);
  await assert.rejects(call('pause_task', { taskId, expectedRevision: state.revision - 1, userId: 'user', reason: 'Stale.' }), /revision conflict/);
  await assert.rejects(call('append_message', { ...args, clientRequestId: 'invalid-reply', replyTo: 'missing' }), /Reply message not found/);
  assert.equal(chatRows(directory), beforeReplay);
  assert.equal(sent.revision, state.revision, 'a message does not change the revision');
  // A task cannot be completed past a question its agent has not read.
  const finished = { ...state.checkpointDraft, nextStep: null, checks: [{ name: 'Task verified', command: null, result: 'passed', evidence: 'Checked.' }] };
  await assert.rejects(call('complete_task', { ...owner(state), checkpoint: finished }), /Unread user messages/);
  assert.equal((await call('get_thread', { taskId })).unreadMessages.at(-1)!.id, sent.message.id);
});

test('expired claims recover safely and user pause, unblock, and cancellation revoke old owners', async t => {
  let now = Date.parse('2026-12-04T12:00:00Z');
  const { call, create, taskId } = await fixture(t, () => now);
  let state = await create();
  state = await call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-a' });
  const staleOwner = owner(state);
  now += (CLAIM_SECONDS + 1) * 1000;
  await assert.rejects(call('renew_claim', staleOwner), /You need a current lease/);
  assert.equal((await call('get_thread', { taskId })).leaseExpired, true);
  state = await call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-b' });
  assert.match(state.message.body, /expired claim/);
  await assert.rejects(call('renew_claim', { ...staleOwner, expectedRevision: state.revision }), /You need a current lease/);
  const currentOwner = owner(state);
  state = await call('pause_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Wait for my review.' });
  assert.equal(state.thread.status, 'paused');
  await assert.rejects(call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-c' }), /cannot be claimed/);
  await assert.rejects(call('renew_claim', { ...currentOwner, expectedRevision: state.revision }), /You need a current lease/);
  state = await call('resume_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Review finished; continue.' });
  state = await call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-c' });
  const blocked = { ...state.checkpointDraft, summary: 'Waiting on a required fixture.', nextStep: 'Use the fixture once it is supplied.', blockers: ['User needs to supply the fixture.'] };
  state = await call('release_task', { ...owner(state), checkpoint: blocked, status: 'blocked' });
  await assert.rejects(call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-d' }), /cannot be claimed/);
  state = await call('resume_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Fixture is ready.' });
  assert.deepEqual(state.thread.checkpoint.blockers, []);
  state = await call('cancel_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Task is no longer needed.' });
  assert.equal(state.thread.status, 'cancelled');
  assert.equal(state.thread.checkpoint.nextStep, null);
  await assert.rejects(call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-e' }), /cannot be claimed/);
});

test('invalid checkpoints, missing tasks, and corrupt old chat files cannot erase history', async t => {
  const { call, create, taskId, repository, directory, goalId } = await fixture(t);
  let state = await create();
  state = await call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-a' });
  const before = chatRows(directory);
  await assert.rejects(call('complete_task', { ...owner(state), checkpoint: { ...state.checkpointDraft, nextStep: null } }), /acceptance criterion/);
  await assert.rejects(call('release_task', { ...owner(state), checkpoint: state.checkpointDraft, status: 'blocked' }), /explain its blockers/);
  assert.equal(chatRows(directory), before);
  await callGoalTool(repository.workspace, 'delete_node', { nodeId: taskId });
  let read = await call('get_thread', { taskId });
  assert.equal(read.task.exists, false);
  assert.equal(read.thread.messages.length, state.thread.messages.length);
  state = await call('release_task', { ...owner(state), checkpoint: { ...state.checkpointDraft, summary: 'Task was removed.', blockers: ['Task no longer exists.'], nextStep: 'Ask the user how to proceed.' }, status: 'blocked' });
  state = await call('resume_task', { taskId, expectedRevision: state.revision, userId: 'user', reason: 'Attempting recovery.' });
  await assert.rejects(call('claim_task', { taskId, expectedRevision: state.revision, providerHandle: 'claude', agentName: 'agent-b' }), /task was deleted/);
  // Files of Goaal 1.4 or older that can't be read stay as they are, and are reported until they can.
  sql(directory, 'UPDATE workspace SET files_moved = 0');
  const folder = join(directory, 'goals', goalId);
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'task-status.json');
  for (const damaged of ['{broken', JSON.stringify({ format: 'goaal-task-status', version: 999, goalId, tasks: [] })]) {
    await writeFile(file, damaged);
    const saved = chatRows(directory);
    await assert.rejects(call('list_threads'), /file was not changed/);
    await assert.rejects(call('append_message', { taskId, authorId: 'user', authorKind: 'user', clientRequestId: 'no-overwrite', body: 'Keep the file.' }), /file was not changed/);
    assert.equal(await readFile(file, 'utf8'), damaged);
    assert.equal(chatRows(directory), saved);
  }
  await rm(file);
  assert.equal((await repository.readAll()).length, 1);
});

test('every agent must claim with a provider handle and a name, which sign all its messages', async t => {
  const { call, create, taskId, repository } = await fixture(t);
  let state = await create();
  const claim = (identity: Record<string, unknown>) => call('claim_task', { taskId, expectedRevision: state.revision, ...identity });
  for (const identity of [
    {}, { providerHandle: 'claude' }, { agentName: 'max' }, { agentId: 'claude-123' },
    { providerHandle: ':claude', agentName: 'max' }, { providerHandle: 'Claude', agentName: 'max' },
    { providerHandle: 'claude', agentName: '' }, { providerHandle: 'claude', agentName: 'max:other' },
  ]) await assert.rejects(claim(identity), { name: 'ZodError' }, JSON.stringify(identity));
  assert.equal((await repository.readAll())[0].status, 'ready');

  state = await claim({ providerHandle: 'claude', agentName: 'max' });
  const { agentId } = state.thread.lease!;
  assert.deepEqual(parseAgentId(agentId), { provider: 'claude', name: 'max' });
  assert.equal(parseAgentId('claude-788062739045'), null);
  const message = { taskId, authorKind: 'agent', clientRequestId: 'one', body: 'Working on it.' };
  await assert.rejects(call('append_message', { ...message, authorId: 'someone-else' }), /Join this chat first/);
  state = await call('append_message', { ...message, authorId: agentId });
  state = await call('release_task', { ...owner(state), checkpoint: { ...state.checkpointDraft, summary: 'Handing over.', nextStep: 'Continue.' } });
  const agents = state.thread.messages.filter(item => item.author.kind === 'agent');
  assert.deepEqual(agents.map(item => item.author.id), [agentId, agentId, agentId]);

  // The same agent claiming again is a new session.
  state = await claim({ providerHandle: 'claude', agentName: 'max' });
  assert.notEqual(state.thread.lease!.agentId, agentId);
});

test('Claude and Codex answer the right posts and see only outstanding replies', async t => {
  const { create, call, taskId, directory, cli } = await fixture(t);
  await create();
  const join = async (name: string) => (await call('join', { taskId, providerHandle: name, agentName: name })).agentId;
  const claude = await join('claude');
  const codex = await join('codex');
  const post = (authorId: string, type: string, body: string, replyTo?: string) =>
    call('append_message', { taskId, authorKind: 'agent', authorId, clientRequestId: body, type, body, replyTo });
  const first = await post(claude, 'question', '@Codex Can you test?');
  assert.match(first.reminder!, /replyTo/);
  const second = await post(claude, 'progress', '@codex Review this too.');
  const other = await post(codex, 'question', 'Any blockers?');
  const pending = await cli('chat', 'show', taskId, '--agent', codex);
  assert.deepEqual(pending.pendingReplies.map(item => item.id), [first.message.id, second.message.id]);
  const before = chatRows(directory);
  await assert.rejects(post(codex, 'answer', 'Tests passed.'), (error: Error) =>
    error.message.includes('replyTo') && error.message.includes(first.message.id) && error.message.includes('Can you test?'));
  assert.equal(chatRows(directory), before);
  const answer = await post(codex, 'answer', 'Tests passed.', first.message.id);
  assert.equal(answer.reminder, undefined);
  assert.deepEqual(answer.pendingReplies.map(item => item.id), [second.message.id]);
  assert.equal((await post(codex, 'answer', 'Tests passed.', first.message.id)).replayed, true);
  assert.deepEqual((await post(codex, 'decision', 'Reviewed.', second.message.id)).pendingReplies, []);
  const returning = await call('join', { taskId, providerHandle: 'codex', agentName: 'Codex' });
  assert.notEqual(returning.agentId, codex);
  assert.deepEqual(returning.pendingReplies, [], 'old replies and own questions stay cleared across sessions');
  const sameName = await call('join', { taskId, providerHandle: 'claude', agentName: 'codex' });
  assert.deepEqual(sameName.pendingReplies.map(item => item.id), [first.message.id, second.message.id, other.message.id]);
  await post(claude, 'answer', 'None.', other.message.id);
  const read = await call('get_thread', { taskId, agentId: claude });
  assert.deepEqual(read.pendingReplies, []);
  assert.deepEqual(read.thread.messages.filter(item => item.type === 'answer').map(item => item.replyTo), [first.message.id, other.message.id]);
});

test('MCP post receipts stay under 5,000 characters on a large goal and preserve unread work', async t => {
  const { create, call, taskId, repository, env } = await fixture(t);
  const { thread } = await create();
  const notes = 'n'.repeat(15000);
  await callGoalTool(repository.workspace, 'set_notes', { tabId: thread.goalId, nodeId: taskId, notes });
  for (let i = 0; i < 6; i++) {
    await callGoalTool(repository.workspace, 'add_task', {
      tabId: thread.goalId, parentId: taskId, title: 'Hidden child', notes: 'Private subtask details. '.repeat(400),
    });
  }
  const joined = await call('join', { taskId, providerHandle: 'codex', agentName: 'codex' });
  assert.equal(joined.task.node.notes, notes);
  assert.equal(joined.task.node.children, undefined);
  assert.ok(!('root' in joined.task));
  const claim = await call('claim_task', { taskId, expectedRevision: joined.revision, agentId: joined.agentId, providerHandle: 'codex', agentName: 'codex' });
  const say = (body: string, clientRequestId: string) => call('append_message', { taskId, authorKind: 'user', authorId: 'sam', body, clientRequestId });
  await say('Read this before finishing. '.repeat(200), 'large');
  const latest = await say('Any news?', 'small');
  const client = await connect(t, env, 'small-receipt');
  const args = { taskId, authorKind: 'agent', authorId: joined.agentId, type: 'answer', body: 'Running checks.', replyTo: latest.message.id, clientRequestId: 'result' };
  for (const replayed of [false, true]) {
    const response = await client.callTool({ name: 'goaal_chat_append_message', arguments: args });
    assert.notEqual(response.isError, true);
    const size = JSON.stringify(response.content).length;
    assert.ok(size < 5000, `MCP text took ${size} characters`);
    const receipt = response.structuredContent as ChatState;
    assert.equal(Boolean(receipt.replayed), replayed);
    assert.equal(receipt.agentId, joined.agentId);
    assert.equal(receipt.revision, claim.revision);
    assert.deepEqual(receipt.thread.lease, claim.thread.lease);
    assert.equal(receipt.thread.messages, undefined);
    assert.equal(receipt.message.body, args.body);
    assert.equal(receipt.task.node.id, taskId);
    assert.equal(receipt.task.node.notes, undefined);
    assert.equal(receipt.unreadCount, 4);
    assert.deepEqual(receipt.unreadMessages.map(item => item.id), [latest.message.id]);
    assert.equal(receipt.moreUnread, true);
    assert.equal(receipt.checkpointDraft.throughMessageId, thread.request.messageId);
  }
});

test('search finds messages with all of the words, in one goal or in every goal that is saved', async t => {
  const { call, create, taskId, repository, goalId, cli } = await fixture(t);
  await create();
  const post = async (task: string, body: string) => (await call('append_message', { taskId: task, authorId: 'user', authorKind: 'user', clientRequestId: body.slice(0, 60), body })).message.id;
  const database = await post(taskId, 'We use SQLite as the database.');
  await post(taskId, 'The database is fast.');
  const percent = await post(taskId, 'It is 100% done, see file_name.');
  const long = await post(taskId, `${'Filler words. '.repeat(60)}The needle is here. ${'More words. '.repeat(60)}`);
  const other = await callGoalTool(repository.workspace, 'create_goal', { title: 'Other goal' }) as { tabId: string; rootId: string };
  await call('create_thread', { taskId: other.rootId, userId: 'user', request: 'Pick a sqlite database.', acceptanceCriteria: ['Picked'] });
  type Found = { messages: { messageId: string; goalId: string; title: string; body: string }[] };
  const search = async (query: string, args = {}) => (await call('search', { query, ...args }) as unknown as Found).messages;
  assert.deepEqual((await search('DATABASE sqlite')).map(found => found.goalId), [other.tabId, goalId], 'newest first, in any case and order');
  assert.deepEqual((await search('database sqlite', { goalId })).map(found => found.messageId), [database]);
  assert.equal((await search('database', { limit: 1 })).length, 1);
  // Signs that mean something to the database are plain text here.
  assert.deepEqual((await search('100%')).map(found => found.messageId), [percent]);
  assert.deepEqual((await search('file_name')).map(found => found.messageId), [percent]);
  assert.deepEqual(await search('fileXname'), []);
  assert.deepEqual(await search("' OR 1=1 --"), []);
  const [cut] = await search('needle');
  assert.equal(cut.messageId, long);
  assert.ok(cut.body.length < 410 && cut.body.includes('The needle is here.'));
  assert.equal((await cli<Found>('chat', 'search', 'needle', 'here', '--goal', goalId)).messages.length, 1);
  await assert.rejects(call('search', { query: '  ' }));
  await callGoalTool(repository.workspace, 'close_goal', { tabId: other.tabId });
  assert.deepEqual((await search('database sqlite')).map(found => found.goalId), [goalId], 'not in deleted goals');
});

test('the panel loads the newest messages, an open thread in full, or a search', async t => {
  const { call, create, taskId, repository, goalId } = await fixture(t);
  await create();
  const { agentId } = await call('join', { taskId, providerHandle: 'claude', agentName: 'max' });
  const post = async (body: string, replyTo: string | null = null) => (await call('append_message', { taskId, authorId: agentId, authorKind: 'agent', type: 'progress', clientRequestId: body, body, replyTo })).message.id;
  const question = await post('Early question');
  const early = await post('Early reply', question);
  const deep = await post('Reply to the reply', early);
  for (let index = 0; index < 10; index++) await post(`Filler ${index}`);
  const late = await post('Late reply', question);
  const read = (page = {}) => readChatHistory(repository, repository.workspace, goalId, page);
  const all = await read();
  assert.deepEqual([all.threads[0].messages.length, all.found!.length, all.more], [15, 15, false]);
  const newest = await read({ newest: 3 });
  assert.deepEqual([newest.found!.length, newest.more, newest.revision], [3, true, all.revision]);
  // What the newest ones answer is there too, and says how many answers it has in all.
  assert.equal(newest.threads[0].messages.find(message => message.id === question)!.replies, 2);
  assert.ok(!newest.threads[0].messages.some(message => message.id === early));
  const open = await read({ newest: 3, post: question });
  assert.deepEqual(open.found, newest.found, 'the list stays the same');
  for (const id of [question, early, deep, late]) assert.ok(open.threads[0].messages.some(message => message.id === id));
  const found = await read({ newest: 5, search: 'early' });
  assert.deepEqual([found.found!.toSorted(), found.more], [[question, early].toSorted(), false]);
  await post('One more');
  assert.ok((await read({ newest: 3 })).revision > newest.revision);
});

test('read newest pages first without skipping unread messages or shifting when posts arrive', async t => {
  const { call, create, taskId, cli } = await fixture(t);
  const { thread } = await create();
  const send = (body: string) => call('append_message', { taskId, authorKind: 'user', authorId: 'sam', body, clientRequestId: body });
  for (let i = 1; i <= 21; i++) await send(String(i));
  const newest = await call('get_thread', { taskId });
  assert.equal(newest.thread.messages.length, 20);
  assert.equal(newest.unreadCount, 21);
  assert.equal(newest.moreUnread, true);
  assert.equal(newest.checkpointDraft.throughMessageId, thread.request.messageId);
  await send('22');
  const older = await cli('chat', 'show', taskId, '--before', newest.nextBeforeMessageId!, '--limit', 2);
  assert.equal(older.nextBeforeMessageId, null);
  assert.deepEqual(older.unreadMessages.map(item => item.body), ['1']);
  assert.deepEqual([...older.thread.messages, ...newest.thread.messages].map(item => item.sequence), Array.from({ length: 22 }, (_, i) => i + 1));
  assert.equal(older.checkpointDraft.throughMessageId, thread.request.messageId);
  await assert.rejects(call('get_thread', { taskId, beforeMessageId: 'unknown' }), /beforeMessageId/);
  for (const limit of [0, 101, 1.5]) await assert.rejects(call('get_thread', { taskId, limit }), { name: 'ZodError' });
});
