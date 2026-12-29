# Goaal for ChatGPT

Plan goals as small steps, and let ChatGPT work on them with you. Codex uses the same plugin.

## Use it

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins), choose the plus button, then **Add custom MCP server**.
2. Give it the address `https://mcp.goaal.app/mcp`.
3. Under **Authentication**, choose **OAuth**. ChatGPT finds the rest by itself.
4. ChatGPT sends you to goaal.app, where you allow it. You don't need an account.

You can remove ChatGPT's access in Goaal under **More > Settings > MCP / CLI**.

## Files

- `plugin.json`: the name, the texts of the listing, and the icon.
- `mcp.json`: the address, and where ChatGPT asks for access.
- `skills/`: when and how to use the tools.

## Publish

1. Make the ZIP, with `plugin.json` at its top: `mkdir -p release && (cd packages/connector/chatgpt && zip -r ../../../release/goaal-chatgpt.zip . -x README.md)`
2. Upload it as [OpenAI's guide](https://developers.openai.com/plugins/deploy/submission) says.

OpenAI also wants a page with terms (`termsOfServiceURL`), five test prompts that work and three that must not, and a video. They
aren't in `plugin.json` yet.
