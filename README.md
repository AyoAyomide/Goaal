# Goaal

A goal planner for your terminal, your browser, and your AI assistant. Goaal runs
entirely on your computer: a CLI, an installable web app, and an MCP server all
share one workspace. No account, API key, or cloud service is needed.

## Install

Requires Node.js 22.12 or later (24 recommended).

```sh
npm install --global goaal
goaal
```

`goaal` starts the app in the background and opens it at
[127.0.0.1:4317](http://127.0.0.1:4317). To install it as an app, use
**More (⋯) → Get the app** or your browser's install option.

## Connect your AI assistant

Claude Code and Codex:

```sh
claude mcp add goaal -- goaal mcp
codex mcp add goaal -- goaal mcp
```

Claude Desktop, Cursor, and other clients with a JSON config:

```json
{
  "mcpServers": {
    "goaal": { "command": "goaal", "args": ["mcp"] }
  }
}
```

Without a global install, use `"command": "npx", "args": ["-y", "goaal", "mcp"]`.
If your client says `goaal` was not found (common with nvm), use the full path
that `which goaal` prints. Restart the client after upgrading Goaal to load new tools.

Your assistant can then create goals, add and complete tasks, edit checklists,
attach files, and coordinate work through [task chats](docs/chats.md). Changes
appear in the web app right away.

## Use it from the terminal

```sh
goaal status                                   # Is the app running, and where?
goaal stop                                     # Stop the app; goals are kept
goaal goal create "Learn a skill" --template skill
goaal list
goaal tree <tab-id>
goaal task add "Practice today" --tab <tab-id>
goaal task toggle <node-id> --done
goaal deadline set 2027-01-01T12:00:00Z --tab <tab-id>
goaal export > backup.json
goaal --help
```

IDs come from `list` or `tree`; short IDs such as `id_12` work too. Commands
print JSON.

## Work on a goal together

Share a goal from **More (⋯) → Share goal**, or `goaal share create <goal-id>`,
and send the link. Others join with **Join shared goal** or
`goaal share join <link>`. You see how many people joined and are working on it now,
and only you can stop sharing. See [Sharing](docs/sharing.md).

## Your data

Goals are saved in `~/.goaal/`, one JSON file per goal in `goals/`, so updates keep
your data. Use `--data-dir` or `GOAAL_DATA_DIR` to choose another folder. The app is
only reachable from your own computer and has no login, so don't expose it to a network.

## More

- [Sharing](docs/sharing.md): work on one goal with people on other computers
- [Attachments](docs/attachments.md): scripts, Markdown, and images on tasks
- [Task chats](docs/chats.md): hand work between people and AI agents
- [Live events](docs/events.md): react to changes from other programs
- [Data and settings](docs/data.md): storage, syncing, environment variables
- [Development](docs/development.md): build from source, tests, and releases

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Dependencies keep their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
