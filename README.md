# Goaal

A command-line goal planner with a web preview. Run `goaal` to start the app in
the background and open it in your browser. Keep using the terminal to manage
goals, tasks, checklists, and deadlines. Both views share the same saved goals.

## Set up from source

Use Node.js **24** (recommended), or at least 22.12. In the project folder:

```sh
npm ci
npm run build
npm link --ignore-scripts
goaal
```

After setup, just run `goaal` from any folder. No Vite server or npm command is
needed to use the app. No account or API key is needed.

## Start and stop

```sh
goaal                       # Start in the background and open the web preview
goaal start                 # Same as goaal
goaal preview               # Same as goaal; reopens an existing preview
goaal start --no-open       # Start without opening a browser
goaal start --port 4180     # Choose another port
goaal status                # Show the running process, URL, and data folder
goaal stop                  # Stop the preview; keep all saved goals
goaal --help
```

The default URL is [127.0.0.1:4173](http://127.0.0.1:4173). Closing your terminal
or browser leaves the app running. Starting it again reuses the same process.
To change ports, stop the app first. If another app owns the port, Goaal reports
an error so you can pick a different one. Run `goaal` again after restarting your
computer; Goaal does not install a login service.

The preview is available only on your own computer. Its process details and logs
are stored as `preview.json` and `preview.log` in your data folder. Use the same
`--data-dir` or `GOAAL_DATA_DIR` for start, status, stop, and goal commands.

`npm start` and `npm run cli -- <command>` also work in a source checkout.
The old `goal-org` command remains an alias for existing scripts.

## Package and install

Build an installable package from the source repository:

```sh
npm pack
npm install --global /absolute/path/to/goaal-1.0.0.tgz
goaal
```

`npm pack` builds and includes the web preview, CLI, MCP server, and shared logic.
It excludes saved goals. Users need Node.js installed, but do not need build tools
or the source repository. This is a local package; it has not been published to
the npm registry. Installed packages save goals in `~/.goaal/workspace.json`,
outside the package, so updates keep the data.

## Commands

```sh
goaal goal create "Learn a skill" --template skill
goaal list
goaal tree <tab-id>
goaal task add "Practice today" --tab <tab-id>
goaal task toggle <node-id> --done
goaal task note add <node-id> "Read one chapter" --check
goaal task note check <node-id> 1 --done
goaal deadline set 2027-01-01T12:00:00Z --tab <tab-id>
goaal export > /path/outside/this/project/backup.json
goaal import /path/outside/this/project/backup.json
goaal --help
```

Replace `<tab-id>` and `<node-id>` with IDs from `list` or `tree`. Short IDs such
as `id_12` also work. When several goals exist, pass `--tab` for commands that
need a goal; a task or parent ID can also identify its goal. Commands return JSON
except `tree`, startup messages, and help. Errors go to stderr with a nonzero exit code.

`import` appends goals with fresh IDs; `--replace` replaces the workspace.
Deleting a goal or task also removes its descendants. Use `--help` after any
command to see its options.

## Attach files to a goal or task

Open any goal or task card and choose **Attach files**. Click a filename to preview
it in a larger window, choose **Save** to download it, or **Remove** to detach it.

- Scripts and text files keep their indentation, tabs, and line breaks. Supported
  languages get syntax highlighting; other supported text files use a code view.
- `.md` and `.markdown` files render headings, lists, checklists, tables, links,
  quotes, and fenced code blocks. Embedded HTML is shown as text, and external
  image references become links rather than loading automatically.
- PNG, JPEG, GIF, and WebP files show an image preview with the original proportions.
  SVG and executable binaries are not supported. Scripts are displayed, never run.

Scripts and Markdown are stored inside `workspace.json`. Images are saved as their
own files in `attachments/` next to it, named by their SHA-256, and the workspace
keeps only a small record; copies of a task share one file. Image files no task uses
are deleted a day after they stop being used. JSON backups include image bytes inline,
so imports work on another machine, and older workspaces with inline images move
them to files on the next save. Downloads preserve the original bytes; changing or
removing an attachment does not modify the source file on your computer.

Limits: **256 KB per script/Markdown file**, **1 MB per image**, **32 attachments
per goal/task**, and a **5 MB workspace** limit that images do not count toward.
Text files must use UTF-8. Attaching an image needs a connection to the Goaal
server; images you have opened stay viewable offline.

```sh
goaal attachment add id_12 ./script.py
goaal attachment add id_12 ./plan.md
goaal attachment add id_12 ./diagram.png
goaal attachment list id_12
goaal attachment read id_12 '<attachment-id>' --raw
goaal attachment save id_12 '<attachment-id>' ./downloaded-file.png
goaal attachment remove id_12 '<attachment-id>'
```

Replace `id_12` with a real task/root ID, or use a goal's tab ID. `read` returns JSON
unless `--raw` is used for text. `save` refuses to overwrite an existing file.

MCP tools: `add_attachment`, `list_attachments`, `get_attachment`, and
`remove_attachment`. Add accepts `targetId`, `name`, `content`, and `encoding`
(`utf8` for text, `base64` for images). Read/remove use `attachmentId`. Image reads
also return an MCP image block so agents can see the attachment. Reconnect existing
MCP clients to load these tools. Chat reads include the linked task's attachments.

## Live JSON events

While Goaal runs, other programs can listen for writes to `workspace.json` and
`chats.json` in the same data folder. Direct writes and atomic file replacements
are detected, including changes made by the CLI, MCP, or browser storage API.

```sh
goaal events              # Keep listening; one JSON event per line
goaal events --once       # Exit after the first file-change tick
curl -N http://127.0.0.1:4173/api/events
```

Use the URL from `goaal status` if you chose a different port. The CLI finds it
automatically. Press Ctrl+C to stop listening; Goaal keeps running.

A tick looks like this:

```json
{"id":"server-id:1","type":"tick","timestamp":"2026-12-04T12:00:00Z","file":"chats.json","change":"updated"}
```

Browser code served from the same Goaal origin can listen too:

```js
const events = new EventSource('/api/events');
events.addEventListener('tick', event => {
  const change = JSON.parse(event.data);
  console.log('Reload this file:', change.file);
});
events.addEventListener('ready', () => console.log('Read current state now.'));
events.addEventListener('reset', () => console.log('Reread state; some events may be missing.'));
// events.close() stops this listener.
```

The [SSE stream](https://html.spec.whatwg.org/multipage/server-sent-events.html)
supports `Last-Event-ID` and replays up to 128 recent events. The CLI reconnects
automatically. After a server restart or a gap beyond retained history, a `reset`
event tells consumers to reread current state. New listeners get `ready` and
should read current state before waiting for changes.

Native file watching groups rapid writes; a one-second polling fallback detects
changes when native notifications are unavailable. Ticks may be grouped or
repeated, so reread the latest JSON and use message IDs/revisions to avoid doing
work twice. Events are change signals, not a durable work queue. They contain no
file contents or control tokens. Only the two data files are watched; runtime
files such as `preview.json` are excluded. The event stream is local and does not
enable automatic agent execution. It is served by `goaal`, not the Vite dev server.

## Task chats and agent handoffs

Chats are stored in `chats.json` next to `workspace.json`. The CLI and MCP share
messages, ownership, decisions, checkpoints, and next steps. They work even when
the web preview is stopped. While the preview runs, chat writes emit `tick` events.

Start with `goaal chat protocol` or the MCP tool `goaal_chat_get_protocol`. The
[JSON protocol](docs/chat-protocol.json), [storage schema](docs/chat.schema.json),
and [sample conversation](docs/chat.example.json) are included in install packages.
The sample is fictional; it is not live work.

### Create a task chat

Create or select a task with the existing goal/task commands, then read the current
chat revision and record the user's request:

```sh
goaal chat list
goaal chat create id_12 --request "Fix task sorting" --accept "Tasks appear in the saved order" --user sam --revision 0
goaal chat show id_12
```

Replace `id_12` with a real task ID and `0` with the revision returned by `chat list`.
Repeat `--accept` for more acceptance criteria and `--constraint` for limits on the
work. Only one chat can exist per task. Full task IDs and chat IDs also work.

### Start or resume work

```sh
goaal chat start id_12 --agent agent-a --revision 1
goaal chat renew id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>'
```

Use the latest revision returned by every successful command. Starting claims the
task and returns its conversation, linked task, project context, last checkpoint,
and `checkpointDraft`. It does not launch an agent process. Read the original user
request, checkpoint, and `unreadMessages` before acting. Check the actual files and
any uncertain operations before repeating work.

A claim lasts **120 seconds**. Renew about every **30 seconds**, including while
long tools run. `chat start`, `chat claim`, and `chat resume` are aliases. They claim
ready work or recover an expired claim. A valid claim owned by another agent is
rejected. Stop new actions if your lease expires or renewal fails.

### Messages and checkpoints

```sh
goaal chat send id_12 --user sam --text "Please preserve the saved order." --request-id user-message-1 --revision '<latest-revision>'
goaal chat send id_12 --agent agent-a --lease '<lease-id>' --text "Found the sorting code." --request-id progress-1 --revision '<latest-revision>'
goaal chat show id_12
```

Use `--reply-to` to answer an earlier message, and `--type question`, `answer`,
`decision`, `error`, or `progress` to describe it. A tool message uses `--tool` with
its owning `--agent` and `--lease`. User messages need no lease. Reusing a request
ID with identical content returns the original message without adding another;
changed content with the same ID is rejected.

Save the latest response's `checkpointDraft` object to `checkpoint.json`. Edit its
summary, completed steps, next step, blockers, decisions, checks, artifacts, and
pending operations. Keep `throughMessageId` from that response. Then save progress
or hand it off:

```sh
goaal chat checkpoint id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>' --file checkpoint.json
goaal chat handoff id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>' --file checkpoint.json
```

Reread before each write: a checkpoint save adds a message and changes the revision.
If newer messages arrive, old revisions and checkpoint cursors are rejected. Read
and review them before preparing a new checkpoint. `--file -` reads JSON from stdin.
Create/checkpoint/handoff accept `--context context.json` to save `projectRoot`,
`branch`, `baseCommit`, `workingTreeSummary`, and `relatedFiles` for code work.

A handoff saves the checkpoint and releases the claim in one write. Another agent
can then read and resume it:

```sh
goaal chat show id_12
goaal chat resume id_12 --agent agent-b --revision '<latest-revision>'
```

Use `chat handoff --blocked` with a nonempty blockers list if work cannot continue.
User controls are `chat pause`, `chat unpause` (also `unblock`), and `chat cancel`;
each requires `--reason` and `--revision`, and accepts `--user`. Unpause/unblock
returns the task to ready; an agent must then claim it. Paused or cancelled tasks
are never reclaimed automatically. If a command's response is lost, use `chat show`
to inspect the actual state and recover the current lease before trying again.

### Complete work

Use `chat complete` with `--agent`, `--lease`, `--revision`, and `--file`. Its
checkpoint must have `nextStep: null`, no blockers or unfinished operations, and
a passed check with evidence for each acceptance criterion. A check's `name` must
exactly match its criterion; all recorded checks must pass. Goaal records evidence
supplied by the agent; it does not execute those checks itself.

Completing a chat does not toggle the Goaal task's completion flags. Use
`goaal task toggle <task-id> --done` separately only when its entire subtree is
finished: that command completes descendants and checklists too.

### MCP tools

| CLI | MCP tool |
| --- | --- |
| `chat protocol` | `goaal_chat_get_protocol` |
| `chat list` / `chat show` | `goaal_chat_list_threads` / `goaal_chat_get_thread` |
| `chat create` / `chat send` | `goaal_chat_create_thread` / `goaal_chat_append_message` |
| `chat start`, `claim`, or `resume` | `goaal_chat_claim_task` |
| `chat renew` | `goaal_chat_renew_claim` |
| `chat checkpoint` / `chat handoff` | `goaal_chat_save_checkpoint` / `goaal_chat_release_task` |
| `chat pause` / `chat unpause` / `chat cancel` | `goaal_chat_pause_task` / `goaal_chat_resume_task` / `goaal_chat_cancel_task` |
| `chat complete` | `goaal_chat_complete_task` |

**Reconnect an existing MCP client after upgrading** so it loads the new tools.
MCP uses `expectedRevision`, `agentId`, and `leaseId` where CLI flags use
`--revision`, `--agent`, and `--lease`. The tool schemas describe every input.

All mutations use a shared file lock and atomic replacement. The global chat
revision is separate from the workspace revision. Reads do not reset corrupt
files; deleted tasks retain their chat history but cannot be claimed. Back up
`chats.json` alongside `workspace.json`; workspace export covers goals, not chats.
History is capped at 10 MB and messages at 20,000 characters, with explicit errors
instead of silent deletion.

Goaal trusts local callers: author IDs are labels, not accounts. Leases coordinate
chat updates; they do not stop an agent editing files or using other tools. Reading
a chat or receiving a tick is not permission to perform unrelated work. There is
no browser chat panel or chat HTTP API yet.

## Developing the web preview

Use `npm run dev` for live updates while editing the interface. After editing,
run `npm run build` to update the preview served by `goaal`. For server changes,
restart with `goaal stop` followed by `goaal`.

The web preview can also be installed through **More (⋯) → Get the app** or your
browser's install option. It works offline after its first online visit.
Development mode does not use a service worker. A static copy of `dist/` alone
does not provide the file-saving API.

## Your data

The web preview, CLI, and MCP server share one workspace file. Source checkouts
keep using `data/workspace.json`; installed packages use `~/.goaal/workspace.json`.
The path stays the same when you run commands from another folder. Use
`goaal --data-dir /path/to/goals list` or `GOAAL_DATA_DIR` to choose another folder.
To move existing goals to an installed copy, set `GOAAL_DATA_DIR` to the old data
folder, or export and import them. Back up your workspace outside the repository. It survives browser storage clearing and server restarts. Existing
browser goals migrate into the file when the app connects.

Offline edits remain in the browser and sync on reconnect. Other browsers using the
same server sync about every two seconds. Separate installations do not share data.
Independent changes merge by ID; deletion wins over edits to a deleted item, and the
later write wins for competing changes to the same field. Camera position and the
selected tab stay local. Save warnings appear in the header only when needed.

Goaal has **one shared workspace and no authentication**. Commands bind to localhost
by default. Do not expose the storage API publicly without access control and HTTPS.
Vite development and preview servers are for local use, not production hosting.
For a trusted local network, you can explicitly opt in with
`npm run dev -- --host 0.0.0.0`; everyone who can reach it can edit the workspace.

The data folder, test workspaces, local agent settings, `.env` files, and common
backup names are ignored by Git. Check any exports before committing them.

## Settings

Set environment variables in your shell or MCP client configuration. The CLI and
MCP server do not automatically load a `.env` file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GOAAL_DATA_DIR` | Source: `data/`; installed: `~/.goaal/` | Choose the workspace storage folder. |
| `GOAAL_APP_PORT` | `4173` | Default web preview port; `--port` overrides it. |
| `GOAAL_APP_SERVER` | Disabled | Set to `1` to opt into the older MCP-hosted preview. |
| `PLAYWRIGHT_PORT` | `4175` | Port for the separate browser-test server. |
| `PLAYWRIGHT_CHANNEL` | Bundled Chromium | Optional browser channel, such as `chrome`. |

For hosted use, the data directory must be on persistent storage. File locks and
atomic writes protect simultaneous local processes; browser saves also check revisions.

## MCP server

The standalone server uses the official MCP SDK over stdio. It shares storage and
operations with the CLI. Configure your MCP client with absolute paths:

```json
{
  "mcpServers": {
    "goaal": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/Goaal/server/mcp.js"],
      "env": { "GOAAL_DATA_DIR": "/absolute/path/to/Goaal/data" }
    }
  }
}
```

For Codex, the equivalent command is:

```sh
codex mcp add goaal -- /absolute/path/to/node /absolute/path/to/Goaal/server/mcp.js
```

Use Node directly: stdio is reserved for JSON-RPC, so avoid npm wrappers that print
extra output. The client starts and manages the MCP process. Use `goaal` to run the web preview
independently. MCP edits appear in the preview when both use the same data folder.
The older MCP-hosted preview is available with `GOAAL_APP_SERVER=1`; it should not
share a port with the CLI preview. Restart an existing MCP connection after
upgrading if its old preview still occupies port 4173.

Available tools: `list_goals`, `get_goal_map`, `create_goal`, `rename_goal`,
`close_goal`, `set_deadline`, `add_task`, `rename_node`, `set_collapsed`,
`toggle_task`, `delete_node`, `set_notes`, `add_note`, `check_note`,
`export_workspace`, and `import_workspace`.
The app also has an in-page console under **More (⋯) → MCP / CLI**.

## Development and tests

```sh
npm ci
npm run test:server
```

For the optional browser app and the full checks:

```sh
npx playwright install chromium
npm run check
```

`check` runs server tests, builds the app, then runs browser tests. On Linux, use
`npx playwright install --with-deps chromium` to install system dependencies too.
Browser tests use their own server on port 4175 and `.test-data/`; server tests use
temporary folders. Your live `data/` workspace is not used.

The GitHub [CI workflow](.github/workflows/ci.yml) runs these checks for pull requests
and pushes to `main`, using [checkout](https://github.com/actions/checkout) and
[setup-node](https://github.com/actions/setup-node).

| Folder | Contents |
| --- | --- |
| `src/` | Browser app, styling, templates, and sync logic. |
| `server/` | File storage, CLI/MCP operations, and local HTTP server. |
| `bin/` | Terminal command entry point. |
| `public/` | Icons, theme script, and third-party notices. |
| `tests/` | Browser and server tests. |

Regenerate app icons with `node scripts/generate-icons.mjs`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and pull requests, and
[SECURITY.md](SECURITY.md) for private vulnerability reports.
Maintainers can use [the GitHub setup guide](docs/GITHUB_SETUP.md) for the first push.

## License

[MIT](LICENSE), using the [standard MIT license](https://opensource.org/license/mit).
Dependencies keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
