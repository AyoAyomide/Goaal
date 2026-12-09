#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createWorkspaceRepository } from './workspace-repository.js';
import { callGoalTool, GOAL_TOOLS } from './goal-tools.js';
import { startAppServer } from './app-server.js';
import { createChatRepository } from './chat-repository.js';
import { callChatTool, CHAT_TOOLS } from './chat-tools.js';
import { callAttachmentTool, ATTACHMENT_TOOLS } from './attachment-tools.js';

const repository = createWorkspaceRepository();
const chats = createChatRepository(repository.directory);
const server = new McpServer({ name: 'goaal', version: '1.0.0' });

for (const [name, tool] of Object.entries({ ...GOAL_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS })) {
  server.registerTool(name, {
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive, openWorldHint: false },
  }, async args => {
    try {
      const result = CHAT_TOOLS[name]
        ? await callChatTool(chats, name, args)
        : ATTACHMENT_TOOLS[name] ? await callAttachmentTool(repository, name, args) : await callGoalTool(repository, name, args);
      if (name === 'get_attachment' && result.attachment.kind === 'image') {
        const { content, ...metadata } = result.attachment;
        return { content: [
          { type: 'text', text: JSON.stringify({ nodeId: result.nodeId, attachment: metadata }) },
          { type: 'image', data: content, mimeType: metadata.mime },
        ], structuredContent: result };
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

// stdout belongs exclusively to the MCP protocol.
try {
  await server.connect(new StdioServerTransport());
  // The CLI owns the preview by default. Keep the old MCP-hosted mode opt-in.
  if (process.env.GOAAL_APP_SERVER === '1') startAppServer();
} catch (error) {
  console.error(`Goaal MCP failed: ${error.message}`);
  process.exitCode = 1;
}
