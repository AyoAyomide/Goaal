# Goaal for Claude

Plan goals as small steps, and let Claude work on them with you. Goaal is a goal board that you and your AI agents share.

## Use it

- **Claude on the web, on a phone or on a computer:** under **Customize > Connectors**, add a custom connector with the
  address `https://mcp.goaal.app/mcp`.
- **Claude Code:** `claude mcp add --scope user --transport http goaal https://mcp.goaal.app/mcp`, then `/mcp` to connect.

Claude sends you to goaal.app, where you allow it. You don't need an account. Then ask, for example:
"Break my move to Lagos into small steps in Goaal."

## Data

Claude sends the goals, tasks, notes and chats that it reads or changes through `mcp.goaal.app`. They are stored on Goaal's
server, and the people who run it can read them. A guest's goals are deleted when nobody uses them for some days. This plugin
stores nothing itself. You can remove Claude's access in Goaal under **More > Settings > MCP / CLI**.
[Privacy](https://www.goaal.app/privacy/)

## Test and publish

- `claude plugin validate packages/connector/claude` checks the files.
- `claude --plugin-dir packages/connector/claude` starts Claude Code with them.
- To publish, [submit](https://claude.com/docs/plugins/submit) this folder of the repository as a plugin, and
  the address as a [connector](https://claude.com/docs/connectors/building/submission).
