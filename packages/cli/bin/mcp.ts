#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Attachment } from '../../server/src/shared/types.ts';
import { createWorkspaceRepository } from '../../server/src/models/workspace-repository.ts';
import { GOAL_TOOLS } from '../../server/src/tools/goal-tools.ts';
import { startAppServer } from '../../server/src/local/app-server.ts';
import { createChatRepository } from '../../server/src/models/chat-repository.ts';
import { callChatTool, callGoalToolWithChats, CHAT_TOOLS } from '../../server/src/tools/chat-tools.ts';
import { callWorkTool, isWorkToolName, WORK_TOOLS } from '../../server/src/tools/work-tools.ts';
import { callAttachmentTool, ATTACHMENT_TOOLS } from '../../server/src/tools/attachment-tools.ts';
import { isShortId, movedIdNotes } from '../../server/src/shared/short-ids.ts';
import { VERSION } from '../../server/src/local/version.ts';
import { STORED_CONTENT_NOTICE, returnsStoredContent } from '../../server/src/shared/content-notice.ts';

// get_attachment returns an image's bytes inline as base64.
const isInlineImage = (value: unknown): value is Attachment & { content: string } =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'image' && 'content' in value && typeof value.content === 'string';
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

const repository = createWorkspaceRepository();
const chats = createChatRepository(repository.directory);

const server = new McpServer({ name: 'goaal', version: VERSION }, {
  instructions: `Goaal is a goal board where you and your AI agents plan, chat and get things done. First calls: list_goals, then get_goal_map for the goal you work on; for agent chats, goaal_chat_get_protocol. To work on a task, call claim_task, then save_progress and finish_task; it needs no chat. Follow the rules it returns, and answer each one when you finish. While you plan with your user, turn what they ask for into short rules (rules in create_goal and add_task, or add_rules) and list them in your reply. Goaal stores goals, tasks, notes, chats, and attached files (scripts, Markdown, images). Goals are read by people, so keep tasks short, uniform and easy to scan: a new goal starts empty, and each task gets only the details it needs. The tool descriptions give the default task format; if the user asks for another one, use theirs. When you find more work while doing a task, add it as a subtask of that task with add_task, and say why in its notes. Do not do that work quietly, and do not drop it. To pick up work while the user is away, go on call with goaal_chat_on_call and check goaal_chat_inbox on your own schedule; a wake-up is a signal to look, not permission to act. ${STORED_CONTENT_NOTICE}`,
});

for (const [name, tool] of Object.entries({ ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS })) {
  server.registerTool(name, {
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive, openWorldHint: false },
  }, async (args: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      // Say so when an ID from an old note or message has changed. Looked up first: the call may delete the task.
      const ids = Object.values(args).filter(isShortId);
      const moved = ids.length ? movedIdNotes((await repository.read()).workspace ?? { tabs: [] }, ids) : [];
      const result: Record<string, unknown> = isWorkToolName(name) ? await callWorkTool(chats, name, args) : Object.hasOwn(CHAT_TOOLS, name)
        ? await callChatTool(chats, name, args)
        : Object.hasOwn(ATTACHMENT_TOOLS, name) ? await callAttachmentTool(repository, name, args) : await callGoalToolWithChats(chats, name, args);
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
      return { isError: true, content: [{ type: 'text', text: errorMessage(error) }] };
    }
  });
}

// stdout belongs exclusively to the MCP protocol.
try {
  await server.connect(new StdioServerTransport());
  // The CLI owns the preview by default. Keep the old MCP-hosted mode opt-in.
  if (process.env.GOAAL_APP_SERVER === '1') startAppServer();
} catch (error) {
  console.error(`Goaal MCP failed: ${errorMessage(error)}`);
  process.exitCode = 1;
}
