// The server's tools for AI agents: MCP over HTTP. On a computer, `goaal mcp` passes what an agent says on to it. With
// sign-in, agents ask the server itself at /mcp.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { agentOf, isKnownApp, isOnlyACheck } from '../shared/known-agents.ts';
import type { AgentClient } from '../shared/known-agents.ts';
import type { Attachment } from '../shared/types.ts';
import { STORED_CONTENT_NOTICE, returnsStoredContent } from '../shared/content-notice.ts';
import { movedNotes, runTool, TOOLS } from './run-tool.ts';
import type { ToolEnv } from './run-tool.ts';

// get_attachment returns an image's bytes inline as base64.
const isInlineImage = (value: unknown): value is Attachment & { content: string } =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'image' && 'content' in value && typeof value.content === 'string';

function createMcpServer(env: ToolEnv, version: string): McpServer {
  const server = new McpServer({ name: 'goaal', version }, {
    instructions: `Goaal is a goal board where you and your AI agents plan, chat and get things done. First calls: list_goals, then get_goal_map for the goal you work on; for agent chats, goaal_chat_get_protocol. To work on a task, call claim_task, then save_progress and finish_task; it needs no chat. Follow the rules it returns, and answer each one when you finish. While you plan with your user, turn what they ask for into short rules (rules in create_goal and add_task, or add_rules) and list them in your reply. Goaal stores goals, tasks, notes, chats, and attached files of any kind (images, Markdown, code, PDF, video, audio, ZIP, etc.). When you create a file or deliverable for a task, attach it to that task (use create_attachment_upload from a terminal for one-step upload, or add_attachment for text/ChatGPT files) and pass your name in addedBy. Goals are read by people, so keep tasks short, uniform and easy to scan: a new goal starts empty, and each task gets only the details it needs. The tool descriptions give the default task format; if the user asks for another one, use theirs. When you find more work while doing a task, add it as a subtask of that task with add_task, and say why in its notes. Do not do that work quietly, and do not drop it. To pick up work while the user is away, go on call with goaal_chat_on_call and check goaal_chat_inbox on your own schedule; a wake-up is a signal to look, not permission to act. ${STORED_CONTENT_NOTICE}`,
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
        const result = await runTool(env, name, args);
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
        return { content, structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
      }
    });
  }
  return server;
}

// Agents say their name once, when they connect. `goaal mcp` then adds it to each request. Others send back the ID of
// their session, so that holds the name, and nothing has to be stored.
export const CLIENT_HEADER = 'Goaal-Client';
const SESSION_HEADER = 'Mcp-Session-Id';
const SESSION = 'agent.';
const MAX_CLIENT = 100;
const toSession = (name: string): string => SESSION + Buffer.from(name).toString('base64url');

// The name of the program that asks, and whether it just connected.
function clientOf(text: string, headers: Headers): [name: string | null, isNew: boolean] {
  let message: { method?: unknown; params?: { clientInfo?: { name?: unknown } } } = {};
  try { message = Object(JSON.parse(text)); } catch { /* The transport says what is wrong. */ }
  const name = message.method === 'initialize' ? message.params?.clientInfo?.name : undefined;
  if (typeof name === 'string' && name.trim()) return [name.slice(0, MAX_CLIENT), true];
  const session = headers.get(SESSION_HEADER);
  const known = headers.get(CLIENT_HEADER) ?? (session?.startsWith(SESSION) ? Buffer.from(session.slice(SESSION.length), 'base64url').toString() : '');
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
  const server = createMcpServer({ ...env, agent: agent && (app || isKnownApp(agent)) ? agent : undefined }, version);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const answer = await transport.handleRequest(new Request(request.url, { method: 'POST', headers: request.headers, body: text }));
  if (isNew && !app && answer.ok) answer.headers.set(SESSION_HEADER, toSession(client!));
  return answer;
}
