#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createWorkspaceRepository } from './workspace-repository.js';
import { callGoalTool, GOAL_TOOLS } from './goal-tools.js';
import { startAppServer } from './app-server.js';

const repository = createWorkspaceRepository();
const server = new McpServer({ name: 'goaal', version: '1.0.0' });

for (const [name, tool] of Object.entries(GOAL_TOOLS)) {
  server.registerTool(name, {
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive, openWorldHint: false },
  }, async args => {
    try {
      const result = await callGoalTool(repository, name, args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

// stdout belongs exclusively to the MCP protocol.
try {
  await server.connect(new StdioServerTransport());
  // Serve the installed app and its storage API so MCP changes show up there.
  startAppServer();
} catch (error) {
  console.error(`Goaal MCP failed: ${error.message}`);
  process.exitCode = 1;
}
