# Security

## Scope

Goaal is a local app with one shared workspace. It has no accounts or authentication.
Anyone who can reach its storage API can read and edit that workspace.
Development and preview commands bind to localhost by default. If you choose to expose
Goaal to a network, put access control and HTTPS in front of it first.
Vite's development and preview servers are not production hosting servers.

MCP clients can read, edit, import, and delete goals. Connect only clients you trust.
The CLI preview binds only to `127.0.0.1`. Its stop endpoint requires a private
control token and rejects browser origins. The storage API still has no login.
The MCP process serves the older preview only when `GOAAL_APP_SERVER=1` is set. Back up your workspace before importing or deleting data.

Chat author IDs are self-declared labels. Chat leases prevent accidental competing
updates; they are not an authentication boundary and cannot restrict filesystem
access or external tools. Keep chats private along with the workspace.

Only the current main branch is maintained. No response-time guarantee is offered.

## Reporting a vulnerability

Use GitHub's **Security → Report a vulnerability** when private reporting is enabled.
Do not include exploit details, credentials, saved workspaces, or private data in public issues.
If private reporting is unavailable, open an issue asking the maintainer to provide a
private contact method, without describing the vulnerability publicly.

Include the affected version, steps to reproduce with sample data, expected impact,
and a possible fix if you have one.
