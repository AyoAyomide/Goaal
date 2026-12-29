# Connectors

What each AI app needs to work with goals at goaal.app. Every folder stands by itself, and has no code: the tools are on the
server (`packages/server`), and all apps use the same address, `https://mcp.goaal.app/mcp`.

| Folder | For | Format |
| --- | --- | --- |
| [`chatgpt`](chatgpt) | ChatGPT and Codex | Agent Plugins, with OpenAI's own fields |
| [`claude`](claude) | Claude on the web, on phones and on computers, and Claude Code | Claude plugin |
| [`gemini`](gemini) | Gemini CLI. The Gemini app takes the address only | Gemini CLI extension |
| [`grok`](grok) | Grok Build. grok.com takes the address only | Agent Plugins |

- Each folder has the same skill, `skills/goaal/SKILL.md`: when and how to use the tools. Change it in all four.
- They share one version. Raise it in all four when something in them changes.
- `packages/server/tests/connectors.test.ts` checks both, and that the tools which the skill names exist.
- Nobody needs a key. The app asks for access, and the person allows it at goaal.app: see
  [the server's README](../server/README.md#apps-such-as-chatgpt-and-claude).
- For your own server, change the address in the folder that you use.

For goals on your own computer, use `goaal connect`: see [commands.md](../../docs/commands.md).
