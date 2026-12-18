# Goaal

A goal planner for your terminal, your browser, and your AI assistant. Goaal runs
entirely on your computer: a CLI, an installable web app, and an MCP server all
share one workspace. No account, API key, or cloud service is needed.

## Install

No Node.js needed. On macOS or Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/AyoAyomide/Goaal/main/public/install.sh | sh
```

On Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/AyoAyomide/Goaal/main/public/install.ps1 | iex
```

The installer downloads the `goaal` program for your computer from the latest
[release](https://github.com/AyoAyomide/Goaal/releases), checks its SHA-256 checksum,
and adds it to your PATH. Run it again to update; `goaal uninstall` removes Goaal and
keeps your goals. With Node.js 22.12 or later you can also `npm install --global goaal`.

Then:

```sh
goaal start
```

This starts the app in the background and opens it in your browser, either on this
computer at [127.0.0.1:4317](http://127.0.0.1:4317) or on the hosted site. Both
show the same goals, which never leave your computer. See [The web app](docs/web-app.md).

## Connect your AI assistant

```sh
goaal connect claude      # Claude Code and Claude Desktop
goaal connect cursor
goaal connect codex
goaal connect             # every supported agent found on this computer
```

This adds Goaal's MCP server to the agent's settings, pointing at the installed
`goaal`, so updates keep working. For any other client, `goaal connect --print` shows
the settings to paste. Claude Desktop users can instead open `goaal.mcpb` from a
release for a one-click install. Restart the agent after connecting or upgrading.
`goaal disconnect` removes Goaal again.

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
only reachable from your own computer: other websites are refused, and the hosted
site must be paired with `goaal pair` first. Don't expose it to a network.

## More

- [The web app](docs/web-app.md): the hosted site and this computer's copy, pairing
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
