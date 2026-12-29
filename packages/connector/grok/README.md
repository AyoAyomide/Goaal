# Goaal for Grok

Plan goals as small steps, and let Grok work on them with you.

## grok.com

It takes the address, and none of these files.

1. Open [grok.com/connectors](https://grok.com/connectors), and choose **New Connector > Custom**.
2. Give it the address `https://mcp.goaal.app/mcp`.
3. Grok sends you to goaal.app, where you allow it. You don't need an account.

## Grok Build

- With the skill: `grok --plugin-dir packages/connector/grok`, in a copy of this repository.
- Only the tools: `grok mcp add --transport http goaal https://mcp.goaal.app/mcp`

You can remove Grok's access in Goaal under **More > Settings > MCP / CLI**.
