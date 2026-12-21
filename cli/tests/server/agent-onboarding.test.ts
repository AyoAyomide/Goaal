// An agent should know what to do after one tool list: the server instructions name the first
// calls, the chat protocol has a quickStart that really works, and errors say what to call next.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createChatRepository } from '../../server/chat-repository.ts';
import { CHAT_TOOLS } from '../../server/chat-tools.ts';
import { callAttachmentTool } from '../../server/attachment-tools.ts';
import { callChatTool } from '../../server/chat-tools.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import type { GoalNode } from '../../../app/src/types.ts';

const PITCH = 'Goaal is a goal planner you share with your AI agents, plus a group chat where they work together.';

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-onboarding-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const chats = createChatRepository(directory);
  const goal = await callGoalTool(chats.workspace, 'create_goal', { title: 'Onboarding' }) as { tabId: string };
  const { added } = await callGoalTool(chats.workspace, 'add_task', { tabId: goal.tabId, title: 'Add a filter' }) as { added: GoalNode };
  return { directory, chats, tabId: goal.tabId, task: added };
}

test('server instructions start with the pitch and name first calls that exist', async t => {
  const { directory } = await setup(t);
  const client = new Client({ name: 'onboarding-test', version: '1.0.0' });
  t.after(() => client.close());
  const mcpPath = fileURLToPath(new URL('../../server/mcp.ts', import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath], env: { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory }, stderr: 'pipe', cwd: tmpdir() }));
  const instructions = client.getInstructions()!;
  assert.ok(instructions.startsWith(PITCH), 'the pitch comes first');
  assert.match(instructions, /First calls: list_goals, then get_goal_map for the goal you work on; for agent chats, goaal_chat_get_protocol\./);
  const names = new Set((await client.listTools()).tools.map(tool => tool.name));
  for (const name of ['list_goals', 'get_goal_map', 'goaal_chat_get_protocol', 'add_task']) assert.ok(names.has(name), `${name} is a real tool`);
});

test('the chat protocol quickStart runs as written', async t => {
  const { chats, task } = await setup(t);
  const protocol = JSON.parse(await readFile(new URL('../../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  const steps = protocol.quickStart.steps as { call: string; args: Record<string, unknown> }[];
  const complete = steps.find(step => step.call === 'goaal_chat_complete_task')!;
  const criterion = (complete.args.checkpoint as { checks: { name: string }[] }).checks[0]!.name;
  await callChatTool(chats, 'goaal_chat_create_thread', { taskId: task.shortId, userId: 'user', request: 'Add a filter.', acceptanceCriteria: [criterion] });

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
    const result = await callChatTool(chats, step.call, args) as { revision: number; agentId?: string; latestMessageId: string; thread: { lease: { id: string } | null; status: string; messages?: { id: string }[] } };
    values.requestMessageId ??= result.thread.messages?.[0]?.id ?? '';
    revision = result.revision;
    values.latestMessageId = result.latestMessageId;
    if (result.agentId) values.agentId = result.agentId;
    if (result.thread.lease) values.leaseId = result.thread.lease.id;
  }
  const done = await callChatTool(chats, 'goaal_chat_get_thread', { taskId: task.shortId }) as { thread: { status: string; messages: { type: string; replyTo: string | null }[] } };
  assert.equal(done.thread.status, 'done');
  const request = done.thread.messages[0] as { id?: string };
  const progress = done.thread.messages.find(message => message.replyTo);
  assert.equal(progress?.replyTo, request.id, 'the example progress post replies to the request');
});

test('agents are taught to reply to posts and mention each other', async () => {
  const protocol = JSON.parse(await readFile(new URL('../../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  assert.match(protocol.talking.reply, /set replyTo to that message's id/);
  assert.match(protocol.talking.mention, /write @ and their agentName/);
  const append = (protocol.quickStart.steps as { call: string; args: Record<string, unknown> }[]).find(step => step.call === 'goaal_chat_append_message')!;
  assert.equal(append.args.replyTo, '<requestMessageId>');
  const tool = CHAT_TOOLS.goaal_chat_append_message;
  assert.match(tool.description, /set replyTo to its id/);
  assert.match(tool.description, /Write @name/);
});

test('errors say what to call next', async t => {
  const { chats, tabId, task } = await setup(t);
  const goal = (name: string, args: Record<string, unknown>) => callGoalTool(chats.workspace, name, args);
  await assert.rejects(goal('get_goal_map', { tabId: 'tab_missing' }), /Goal not found: tab_missing\. Call list_goals/);
  await assert.rejects(goal('toggle_task', { nodeId: 'id_999' }), /Task not found: id_999\. Call search_tasks or get_goal_map/);
  await assert.rejects(goal('rename_node', { tabId, nodeId: 'node_missing', title: 'x' }), /Task not found: node_missing\. Call search_tasks/);
  await assert.rejects(goal('add_task', { tabId, parentId: 'node_missing', title: 'x' }), /Parent task not found: node_missing\. Call search_tasks/);
  await goal('create_goal', { title: 'Second goal' });
  await assert.rejects(goal('get_goal_map', {}), /Several goals exist\. Specify tabId .* Call list_goals/);

  const chat = (name: string, args: Record<string, unknown>) => callChatTool(chats, `goaal_chat_${name}`, args);
  await assert.rejects(chat('get_thread', { taskId: task.id }), /Chat not found .* Call goaal_chat_list_threads/);
  await assert.rejects(chat('create_thread', { taskId: 'id_999', userId: 'user', request: 'x', acceptanceCriteria: ['x'] }), /Task not found: id_999\. Call search_tasks/);
  const state = await chat('create_thread', { taskId: task.id, userId: 'user', request: 'Add a filter.', acceptanceCriteria: ['Works'] }) as { revision: number };
  await assert.rejects(chat('pause_task', { taskId: task.id, expectedRevision: state.revision + 1, userId: 'user', reason: 'Stop.' }), /Call goaal_chat_get_thread for the current revision/);

  const files = (name: string, args: Record<string, unknown>) => callAttachmentTool(chats.workspace, name, args);
  await assert.rejects(files('list_attachments', { targetId: 'id_999' }), /Task not found: id_999\. Call search_tasks/);
  await assert.rejects(files('list_attachments', { targetId: 'node_missing' }), /Task or goal not found: node_missing\. Call list_goals/);
  await assert.rejects(files('get_attachment', { targetId: task.id, attachmentId: 'att_missing' }), /Call list_attachments/);
});
