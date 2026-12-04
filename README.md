# Goaal

A local visual planner that turns goals into milestones and tasks. Plan in a
zoomable map, keep several goals in browser-style tabs, and update them from the
app, terminal, or an MCP client.

## Features

- Goals, nested tasks, checklists, progress, and deadlines.
- Editable task cards, light and dark themes, and goal templates.
- Automatic file saving and sync between browsers using the same server.
- Installable PWA with offline editing and sync when reconnected.
- JSON import/export, a terminal CLI, and a standalone MCP server.
- Locally bundled fonts, styles, and icons.

## Quick start

Use Node.js **24** (recommended), or at least 22.12. Clone or download this
repository, then run these commands in its folder:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite, usually [localhost:5173](http://localhost:5173).
No account or API key is needed. The app creates `data/workspace.json` when it saves.

## Build and install the app

```sh
npm run build
npm run preview
```

Open [localhost:4173](http://localhost:4173) while online once. Use **More (⋯) → Get the app**
or your browser's install option. On iOS, use Safari's **Share → Add to Home Screen**.
Installing requires HTTPS or localhost. After the service worker is ready, the
built app can reload offline. Close all app tabs and reopen to load an app update.

Development mode does not use a service worker. Use the built preview to check
offline support. A static copy of `dist/` alone does not provide the file-saving API.

## Your data

The app, CLI, and MCP server share `data/workspace.json`. Back up this file outside
the repository. It survives browser storage clearing and server restarts. Existing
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
| `GOAAL_DATA_DIR` | This project's `data/` folder | Choose the workspace storage folder. |
| `GOAAL_APP_PORT` | `4173` | Port for the app server started by MCP. |
| `GOAAL_APP_SERVER` | Enabled | Set to `0` to disable the MCP app server. |
| `PLAYWRIGHT_PORT` | `4175` | Port for the separate browser-test server. |
| `PLAYWRIGHT_CHANNEL` | Bundled Chromium | Optional browser channel, such as `chrome`. |

For hosted use, the data directory must be on persistent storage. File locks and
atomic writes protect simultaneous local processes; browser saves also check revisions.

## Terminal CLI

The CLI works without Vite or an open browser:

```sh
npm run cli -- list
npm run cli -- goal create "Ship the next release" --template webapp
npm run cli -- tree <tab-id>
npm run cli -- task add "Review the release" --tab <tab-id>
npm run cli -- task toggle <node-id> --done
npm run cli -- deadline set 2027-01-01T12:00:00Z --tab <tab-id>
npm run cli -- --help
```

Use IDs returned by `list` or `tree`. When several goals exist, pass `--tab` for
commands that need a goal; a node or parent ID can also identify its goal.
Commands return JSON except `tree`. Errors go to stderr with a nonzero exit code.

For a JSON backup, run `node bin/goal-org.js export` and redirect the output to a
file outside this repository. `goal-org import backup.json` appends goals with fresh
IDs; `--replace` replaces the workspace. Deleting a goal or task also removes its descendants.

Optionally run `npm link --ignore-scripts` to make `goal-org` and `goaal-mcp`
available on your PATH. The default data folder stays relative to this project,
not your working directory. Use `--data-dir` or `GOAAL_DATA_DIR` to change it.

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
extra output. The client starts and manages the process. When a build exists, MCP
also serves the app and storage API on loopback port 4173. Disable this with
`GOAAL_APP_SERVER=0` if you only need tools.

Available tools: `list_goals`, `get_goal_map`, `create_goal`, `rename_goal`,
`close_goal`, `set_deadline`, `add_task`, `rename_node`, `set_collapsed`,
`toggle_task`, `delete_node`, `export_workspace`, and `import_workspace`.
The app also has an in-page console under **More (⋯) → MCP / CLI**.

## Development and tests

```sh
npm ci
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
