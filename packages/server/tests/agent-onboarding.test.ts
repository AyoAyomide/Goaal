// An agent should know what to do after one tool list: the server instructions name the first
// calls, the chat protocol has a quickStart that really works, and errors say what to call next.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readFile } from 'node:fs/promises';
import type { GoalNode } from '../src/shared/types.ts';

interface Tools { result: { tools: { name: string; description: string }[] } }
const PITCH = 'Goaal is a goal board where you and your AI agents plan, chat and get things done.';

async function setup(t: TestContext) {
  const one = goaal(t, { name: 'onboarding' });
  const goal = await one.tool<{ tabId: string }>('create_goal', { title: 'Onboarding' });
  const { added } = await one.tool<{ added: GoalNode }>('add_task', { tabId: goal.tabId, title: 'Add a filter' });
  return { ...one, tabId: goal.tabId, task: added };
}

test('server instructions start with the pitch and name first calls that exist', async t => {
  const { mcp } = await setup(t);
  const client = await mcp();
  const { instructions } = client;
  assert.ok(instructions.startsWith(PITCH), 'the pitch comes first');
  assert.match(instructions, /First calls: list_goals, then get_goal_map for the goal you work on; for agent chats, goaal_chat_get_protocol\./);
  const names = new Set((await client.request<Tools>('tools/list')).result.tools.map(tool => tool.name));
  for (const name of ['list_goals', 'get_goal_map', 'goaal_chat_get_protocol', 'add_task']) assert.ok(names.has(name), `${name} is a real tool`);
});

test('the chat protocol quickStart runs as written', async t => {
  const { tool, task } = await setup(t);
  const protocol = JSON.parse(await readFile(new URL('../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  assert.deepEqual(await tool('goaal_chat_get_protocol'), protocol, 'agents get the file');
  const steps = protocol.quickStart.steps as { call: string; args: Record<string, unknown> }[];
  const complete = steps.find(step => step.call === 'goaal_chat_complete_task')!;
  const criterion = (complete.args.checkpoint as { checks: { name: string }[] }).checks[0]!.name;
  await tool('goaal_chat_create_thread', { taskId: task.shortId, userId: 'user', request: 'Add a filter.', acceptanceCriteria: [criterion] });

  const values: Record<string, string> = {};
  // Fill <placeholders> from earlier results, the way an agent would.
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/<(\w+)>/g, (_, key: string) => values[key] ?? `<${key}>`);
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    return value;
  };
  let revision = -1;
  for (const step of steps) {
    const args = fill({ ...step.args, taskId: task.shortId }) as Record<string, unknown>;
    if ('expectedRevision' in step.args) assert.equal(step.args.expectedRevision, revision, `${step.call} uses the revision the last call returned`);
    if (step.call === 'goaal_chat_claim_task' && !values.agentId) delete args.agentId;
    const result = await tool<{ revision: number; agentId?: string; latestMessageId: string; thread: { lease: { id: string } | null; status: string; messages?: { id: string }[] } }>(step.call, args);
    values.requestMessageId ??= result.thread.messages?.[0]?.id ?? '';
    revision = result.revision;
    values.latestMessageId = result.latestMessageId;
    if (result.agentId) values.agentId = result.agentId;
    if (result.thread.lease) values.leaseId = result.thread.lease.id;
  }
  const done = await tool<{ thread: { status: string; messages: { type: string; replyTo: string | null }[] } }>('goaal_chat_get_thread', { taskId: task.shortId });
  assert.equal(done.thread.status, 'done');
  const request = done.thread.messages[0] as { id?: string };
  const progress = done.thread.messages.find(message => message.replyTo);
  assert.equal(progress?.replyTo, request.id, 'the example progress post replies to the request');
});

test('agents are taught to reply to posts and mention each other', async t => {
  const client = await goaal(t).mcp();
  const protocol = JSON.parse(await readFile(new URL('../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  assert.match(protocol.talking.reply, /set replyTo to that message's id/);
  assert.match(protocol.talking.mention, /write @ and their agentName/);
  const append = (protocol.quickStart.steps as { call: string; args: Record<string, unknown> }[]).find(step => step.call === 'goaal_chat_append_message')!;
  assert.equal(append.args.replyTo, '<requestMessageId>');
  const tool = (await client.request<Tools>('tools/list')).result.tools.find(item => item.name === 'goaal_chat_append_message')!;
  assert.match(tool.description, /set replyTo to its id/);
  assert.match(tool.description, /Write @name/);
});

test('errors say what to call next', async t => {
  const { tool, tabId, task } = await setup(t);
  const goal = (name: string, args: Record<string, unknown>) => tool(name, args);
  await assert.rejects(goal('get_goal_map', { tabId: 'tab_missing' }), /Goal not found: tab_missing\. Call list_goals/);
  await assert.rejects(goal('toggle_task', { nodeId: 'id_999' }), /Task not found: id_999\. Call search_tasks or get_goal_map/);
  await assert.rejects(goal('rename_node', { tabId, nodeId: 'node_missing', title: 'x' }), /Task not found: node_missing\. Call search_tasks/);
  await assert.rejects(goal('add_task', { tabId, parentId: 'node_missing', title: 'x' }), /Parent task not found: node_missing\. Call search_tasks/);
  await goal('create_goal', { title: 'Second goal' });
  await assert.rejects(goal('get_goal_map', {}), /Several goals exist\. Specify tabId .* Call list_goals/);

  const chat = (name: string, args: Record<string, unknown>) => tool(`goaal_chat_${name}`, args);
  await assert.rejects(chat('get_thread', { taskId: task.id }), /Chat not found .* Call goaal_chat_list_threads/);
  await assert.rejects(chat('create_thread', { taskId: 'id_999', userId: 'user', request: 'x', acceptanceCriteria: ['x'] }), /Task not found: id_999\. Call search_tasks/);
  const state = await chat('create_thread', { taskId: task.id, userId: 'user', request: 'Add a filter.', acceptanceCriteria: ['Works'] }) as { revision: number };
  await assert.rejects(chat('pause_task', { taskId: task.id, expectedRevision: state.revision + 1, userId: 'user', reason: 'Stop.' }), /Call goaal_chat_get_thread for the current revision/);

  const files = (name: string, args: Record<string, unknown>) => tool(name, args);
  await assert.rejects(files('list_attachments', { targetId: 'id_999' }), /Task not found: id_999\. Call search_tasks/);
  await assert.rejects(files('list_attachments', { targetId: 'node_missing' }), /Task or goal not found: node_missing\. Call list_goals/);
  await assert.rejects(files('get_attachment', { targetId: task.id, attachmentId: 'att_missing' }), /Call list_attachments/);
});
