# Your data and settings

The web app, CLI, and MCP server share one data folder: `~/.goaal/` for installed
packages, `data/` in a source checkout. Use `--data-dir` or `GOAAL_DATA_DIR` to
choose another folder. The folder is created readable only by you.

```text
~/.goaal/
  workspace.json        Index: goal order and change history (no goal content)
  goals/<goal-id>.json  One file per goal: its full task tree, notes, and text attachments
  attachments/          Images, one file each, named by SHA-256
  chats.json            Task chats
  shares.json           Shared goals: links and keys (private, never exported)
  settings.json         Which web app goaal start opens, and the hosted site's address
  pairing.json          Browsers paired with goaal pair (SHA-256 hashes only)
  backups/              Earlier workspaces, saved before goals or tasks are removed
```

Each goal file can be up to 5 MB, not counting images. Saving one goal rewrites only
that goal's file and the small index, and the browser can save a goal while an agent
edits a different one without a conflict. To share one goal, send its file from
`goals/`; `goaal import <file>` adds it as a new goal with fresh IDs.

Older single-file workspaces (everything inside `workspace.json`) still open. They
are split into goal files on the next save, after a copy is saved in `backups/`.
Goaal 1.0.0 cannot read the split format, so update every copy that uses the folder.

Before any change that removes goals or tasks (deleting, closing a goal, or an import
that replaces everything), Goaal saves the previous workspace as one file in
`backups/`. The newest 20 are kept. To restore one, stop Goaal and copy it over
`workspace.json`; it is split into goal files again on the next save.

To move goals to another computer, copy the whole folder, or use `goaal export` and
`goaal import`. Existing browser goals migrate into the folder when the app connects.

Offline edits remain in the browser and sync on reconnect. Other browsers using the
same server sync about every two seconds. Separate installations do not share data.
Independent changes merge by ID; deletion wins over edits to a deleted item, and the
later write wins for competing changes to the same field. Camera position and the
selected tab stay local. Save warnings appear in the header only when needed.

Goaal has **one shared workspace and no accounts**. Commands bind to localhost
by default. Pages from this computer's own copy of the app may use the API; other
websites are refused, except the hosted Goaal site after `goaal pair` (see
[The web app](web-app.md)). Do not expose the storage API publicly without access control and HTTPS.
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
| `GOAAL_APP_PORT` | `4317` | Default web preview port; `--port` overrides it. |
| `GOAAL_APP_SERVER` | Disabled | Set to `1` to opt into the older MCP-hosted preview. |
| `GOAAL_HOSTED_URL` | `https://ayoayomide.github.io/Goaal/` | The hosted web app allowed to pair with this computer; overrides `goaal config set hosted-url`. |
| `GOAAL_CACHE_DIR` | OS cache folder | Where the `goaal` binary unpacks its web app. |
| `GOAAL_VERSION`, `GOAAL_INSTALL_DIR`, `GOAAL_NO_MODIFY_PATH`, `GOAAL_DOWNLOAD_URL` | | Options for `install.sh` and `install.ps1`; see the top of each script. |
| `PLAYWRIGHT_PORT` | `4175` | Port for the separate browser-test server. |
| `PLAYWRIGHT_CHANNEL` | Bundled Chromium | Optional browser channel, such as `chrome`. |

For hosted use, the data directory must be on persistent storage. File locks and
atomic writes protect simultaneous local processes; browser saves also check revisions.
