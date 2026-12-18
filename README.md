# Goaal

A goal planner for your terminal, your browser, and your AI assistant. Goaal runs
entirely on your computer: a CLI, a web app, and an MCP server all share one
workspace. No account, API key, or cloud service is needed.

## Install

macOS and Linux:

```sh
curl -fsSL https://goaal.app/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://goaal.app/install.ps1 | iex
```

The installer downloads `goaal` for your computer from the latest
[release](https://github.com/AyoAyomide/Goaal/releases), checks its SHA-256 checksum,
and adds it to your PATH. No Node.js needed. Run it again to update; `goaal uninstall`
removes Goaal and keeps your goals. Then run `goaal start`.

## Connect your AI assistant

```sh
goaal connect claude      # Claude Code and Claude Desktop
goaal connect cursor
goaal connect codex
goaal connect             # every supported agent on this computer
```

`goaal connect --print` shows the settings for any other MCP client, and
`goaal disconnect` removes Goaal again. Claude Desktop can also install `goaal.mcpb`
from a release. Restart the agent after connecting or upgrading.

## Use it from the terminal

```sh
goaal status                                   # Is the app running, and where?
goaal goal create "Learn a skill" --template skill
goaal list
goaal task add "Practice today" --tab <tab-id>
goaal task toggle <node-id> --done
goaal stop
goaal --help
```

IDs come from `list` or `tree`; short IDs such as `id_12` work too. Commands print JSON.

## Features

**Web app.** `goaal start` opens the app on this computer at
[127.0.0.1:4317](http://127.0.0.1:4317) or on [goaal.app](https://goaal.app); both show
the same goals, which never leave your computer. Choose with `goaal start --local`,
`--hosted`, or `goaal config set open hosted|local` (also under **More → Opens**).
goaal.app must be paired once per browser: `goaal start --hosted` does it for you, or
run `goaal pair` and enter the code; `goaal unpair` revokes every browser. Safari
blocks websites from reaching apps on your computer, so use the local copy there.

**Sharing.** Share one goal with people on other computers from **More → Share goal**
or `goaal share create <goal-id>`, and send the link; they join with **Join shared
goal** or `goaal share join <link>`. Everyone keeps their own copy, changes merge
task by task every few seconds through an end-to-end encrypted relay (`relay/`), and
only the person who shared can stop sharing.

**Attachments.** Attach scripts, Markdown, and images (PNG, JPEG, GIF, WebP) to any
task and preview them in the app. Scripts are shown as text and never run. Limits:
256 KB per text file, 1 MB per image, 32 files per task.

**Task chats.** Agents and people hand work over inside a task: a chat records the
request, who is working on it, checkpoints, and decisions, so another agent can pick
up where one stopped. Start with `goaal chat protocol` or the MCP tool
`goaal_chat_get_protocol`; the format is in [cli/protocol/](cli/protocol/).

**Live events.** While Goaal runs, `goaal events` (or `GET /api/events`, server-sent
events) prints one JSON line each time goals or chats change, so other programs can
react.

**Your data.** Goals live in `~/.goaal/`, one JSON file per goal, with images in
`attachments/` and a backup in `backups/` before anything is deleted. Use `--data-dir`
or `GOAAL_DATA_DIR` for another folder, and `goaal export` / `goaal import` to move
goals. Only this computer's copy of the app and paired browsers can use your goals;
other websites are refused. Don't expose Goaal to a network.

## Project layout

| Folder | What's inside |
| --- | --- |
| `app/` | The web app: Vue source in `app/src/`, static files and the install scripts in `app/public/`, browser tests in `app/tests/`. |
| `cli/` | The `goaal` command, MCP server, and local server (`cli/bin/`, `cli/server/`), the chat protocol, build scripts, and server tests. |
| `relay/` | The hosted share relay, a separate service with its own README. |
| `.github/` | CI, release (binaries, `.mcpb`), and goaal.app deploy workflows; contributing and security guides. |

## Development

With Node.js 24: `npm ci`, then `npm run build` and `npm start`. `npm run dev` serves
the web app with live reload, `npm run check` runs type checks, server tests, the build,
and browser tests (run `npx playwright install chromium` once). `npm run build:binary`
builds the single-file `goaal` for this computer into `release/`, and `npm run build:mcpb`
the Claude Desktop bundle. A source checkout keeps its goals in `data/`. Pushing a `v*`
tag runs the release workflow and deploys goaal.app. See
[.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) and
[.github/SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE). Dependencies keep their own licenses; see
[app/public/licenses/](app/public/licenses/NOTICES.md).
