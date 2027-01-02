// The server's tools for AI agents: MCP over HTTP. On a computer, `goaal mcp` passes what an agent says on to it. With
// sign-in, agents ask the server itself at /mcp.
import { createHash, randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { agentOf, isKnownApp, isOnlyACheck } from '../shared/known-agents.ts';
import type { AgentClient } from '../shared/known-agents.ts';
import { isClaimOf } from '../models/task-work.ts';
import type { Attachment, GoalNode } from '../shared/types.ts';
import { STORED_CONTENT_NOTICE, returnsStoredContent } from '../shared/content-notice.ts';
import { mayOnlyWrite } from './rights.ts';
import { movedNotes, runTool, TOOLS } from './run-tool.ts';
import type { ToolEnv } from './run-tool.ts';

const DRIFT_CHECK_TOOLS = new Set(['list_goals', 'get_goal_map', 'search_tasks', 'claim_task', 'goaal_chat_claim_task', 'goaal_chat_inbox']);
const DRIFT_CLAIM_TOOLS = new Set(['claim_task', 'goaal_chat_claim_task']);
const DRIFT_IDLE_MS = 120 * 1000;

async function abandonedClaimReminder(env: ToolEnv, toolName: string, args: Record<string, unknown>, result: Record<string, unknown>): Promise<string | null> {
  // It names a task, so it is not for whoever may only write.
  if (!DRIFT_CHECK_TOOLS.has(toolName) || mayOnlyWrite(env.rights)) return null;
  // Only its own claims: another session of the same app can work on a task at the same time.
  const { session } = env;
  const callerAgentId = typeof args.agentId === 'string' && args.agentId.trim() ? args.agentId.trim() : null;
  if (!session && !callerAgentId) return null;

  const isClaim = DRIFT_CLAIM_TOOLS.has(toolName);
  const currentTaskId = isClaim
    ? (result.task as { taskId?: string; node?: { id?: string } } | undefined)?.taskId
      ?? (result.task as { node?: { id?: string } } | undefined)?.node?.id
      ?? (result.thread as { taskId?: string } | undefined)?.taskId
      ?? null
    : null;
  const currentGoalId = toolName === 'get_goal_map' && typeof result.tabId === 'string' ? result.tabId : null;

  const goalIds = await env.chats.goalIds();
  if (!goalIds.length) return null;
  const now = env.chats.now();
  const open: { goalId: string; taskId: string; title: string; heartbeatAt: string }[] = [];
  for (const goalId of goalIds) {
    const threads = await env.chats.readGoal(goalId);
    for (const thread of threads) {
      if (thread.status !== 'in_progress' || !thread.lease) continue;
      if (Date.parse(thread.lease.expiresAt) <= now) continue;
      if (currentTaskId && thread.taskId === currentTaskId) continue;
      if (thread.lease.agentId !== callerAgentId && !(session && isClaimOf(session, thread.lease.id))) continue;
      if (!isClaim) {
        const otherGoal = currentGoalId !== null && goalId !== currentGoalId;
        const staleTouch = now - Date.parse(thread.lease.heartbeatAt) >= DRIFT_IDLE_MS;
        if (!otherGoal && !staleTouch) continue;
      }
      open.push({ goalId, taskId: thread.taskId, title: thread.title, heartbeatAt: thread.lease.heartbeatAt });
    }
  }
  if (!open.length) return null;

  const shortIds = new Map<string, string>();
  const { workspace } = await env.repository.read();
  const collect = (node: GoalNode): void => {
    if (node.shortId) shortIds.set(node.id, node.shortId);
    for (const child of node.children ?? []) collect(child);
  };
  for (const tab of workspace?.tabs ?? []) collect(tab.tree);

  const first = open[0]!;
  const label = `${shortIds.get(first.taskId) ?? first.taskId} ("${first.title.trim()}")`;
  return open.length === 1
    ? `Reminder: you still have ${label} in progress. Call finish_task if done, save_progress, or hand_off_task if moving on.`
    : `Reminder: you still have ${label} (+${open.length - 1} more) in progress. Call finish_task if done, save_progress, or hand_off_task if moving on.`;
}

// get_attachment returns an image's bytes inline as base64.
const isInlineImage = (value: unknown): value is Attachment & { content: string } =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'image' && 'content' in value && typeof value.content === 'string';

function createMcpServer(env: ToolEnv, version: string): McpServer {
  const server = new McpServer({ name: 'goaal', version }, {
    instructions: `Goaal is a goal board where you and your AI agents plan, chat and get things done. With a task ID, call get_task_work: it gives that task in full. Without one, call list_goals, then get_goal_map for a short outline of the goal, then get_task_work for one task. Do not read a whole goal to find one task. For agent chats, call goaal_chat_get_protocol. To work on a task, call claim_task before editing, save_progress on milestones, and always call finish_task (or hand_off_task if blocked/incomplete) before ending your reply; it needs no chat. Follow the rules it returns, and answer each one when you finish. While you plan with your user, turn what they ask for into short rules (rules in create_goal and add_task, or add_rules) and list them in your reply. Goaal stores goals, tasks, notes, chats, and attached files of any kind. When you create a deliverable for a task, attach it (create_attachment_upload from a terminal, or add_attachment in chat apps) with addedBy. Keep tasks short and easy to scan: a new goal starts empty, and each task gets only the details it needs. When you find more work while doing a task, add it as a subtask with add_task and say why in its notes. Many apps ask the user before every change, so do more in one call: tasks in create_goal, add_tasks for several tasks, and items in check_note for several checkboxes. To pick up work while the user is away, use goaal_chat_on_call and check goaal_chat_inbox on your own schedule. ${STORED_CONTENT_NOTICE}`,
  });
  for (const [name, tool] of Object.entries(TOOLS)) {
    const meta = 'meta' in tool ? tool.meta : undefined;
    server.registerTool(name, {
      description: tool.description,
      inputSchema: tool.schema,
      annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive, openWorldHint: false },
      ...(meta ? { _meta: meta } : {}),
    }, async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        const moved = await movedNotes(env, Object.values(args));
        // Only here: installed goaal commands ask without detail, and print everything.
        const result = await runTool(env, name, name === 'get_goal_map' ? { ...args, detail: args.detail ?? 'outline' } : args);
        if (name === 'get_attachment' && isInlineImage(result.attachment)) {
          const { content, ...metadata } = result.attachment;
          return { content: [
            { type: 'text', text: JSON.stringify({ nodeId: result.nodeId, attachment: metadata }) },
            { type: 'image', data: content, mimeType: metadata.mime },
          ], structuredContent: result };
        }
        const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(result) }];
        // Mark stored scripts and notes as data before the agent reads them.
        if (returnsStoredContent(name, result)) content.unshift({ type: 'text', text: STORED_CONTENT_NOTICE });
        if (moved.length) content.unshift({ type: 'text', text: moved.join(' ') });
        const reminder = await abandonedClaimReminder(env, name, args, result).catch(() => null);
        if (reminder) content.unshift({ type: 'text', text: reminder });
        return { content, structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
      }
    });
  }
  return server;
}

// Agents say their name once, when they connect. `goaal mcp` then adds it to each request, with an ID of its own. Others
// send back the ID of their session, so that holds the name, and nothing has to be stored.
export const CLIENT_HEADER = 'Goaal-Client';
const PROGRAM_HEADER = 'Goaal-Session';
const SESSION_HEADER = 'Mcp-Session-Id';
const SESSION = 'agent.';
const MAX_CLIENT = 100;
const toSession = (name: string): string => `${SESSION}${Buffer.from(name).toString('base64url')}.${randomUUID()}`;

// A short form of it, for the claims. Everyone who reads a chat can see those, and must not learn the ID itself.
// Nothing for a session from before they had an ID.
function sessionOf(headers: Headers): string | undefined {
  const given = headers.get(PROGRAM_HEADER) || headers.get(SESSION_HEADER);
  if (!given || (given.startsWith(SESSION) && !given.slice(SESSION.length).includes('.'))) return undefined;
  return createHash('sha256').update(given).digest('hex').slice(0, 16);
}

// The name of the program that asks, and whether it just connected.
function clientOf(text: string, headers: Headers): [name: string | null, isNew: boolean] {
  let message: { method?: unknown; params?: { clientInfo?: { name?: unknown } } } = {};
  try { message = Object(JSON.parse(text)); } catch { /* The transport says what is wrong. */ }
  const name = message.method === 'initialize' ? message.params?.clientInfo?.name : undefined;
  if (typeof name === 'string' && name.trim()) return [name.slice(0, MAX_CLIENT), true];
  const session = headers.get(SESSION_HEADER);
  const known = headers.get(CLIENT_HEADER) ?? (session?.startsWith(SESSION) ? Buffer.from(session.slice(SESSION.length).split('.')[0]!, 'base64url').toString() : '');
  return [known.slice(0, MAX_CLIENT).trim() || null, false];
}

// Each request stands by itself, so agents go on after the server was started again.
// `app`: the app that the person allowed, and its address. Others say who they are.
export async function answerMcp(env: ToolEnv, request: Request, version: string, app?: AgentClient): Promise<Response> {
  const text = await request.text();
  const [client, isNew] = clientOf(text, request.headers);
  const agent = app ? agentOf(app) : client && !isOnlyACheck(client) ? agentOf({ name: client, host: null }) : undefined;
  // Members shows it from now on. Without that, it can still work.
  if (agent) await env.agents?.note(agent, { connected: !app }).catch(error => { console.error('Could not note an agent:', (error as Error).name); });
  // An editor that Goaal does not know can run any agent, so there the agent says who it is.
  const server = createMcpServer({ ...env, agent: agent && (app || isKnownApp(agent)) ? agent : undefined, session: sessionOf(request.headers) }, version);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const answer = await transport.handleRequest(new Request(request.url, { method: 'POST', headers: request.headers, body: text }));
  if (isNew && answer.ok) answer.headers.set(SESSION_HEADER, toSession(client!));
  return answer;
}
