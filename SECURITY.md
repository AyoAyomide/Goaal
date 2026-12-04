# Security

## Scope

Goaal is a local app with one shared workspace. It has no accounts or authentication.
Anyone who can reach its storage API can read and edit that workspace.
Development and preview commands bind to localhost by default. If you choose to expose
Goaal to a network, put access control and HTTPS in front of it first.
Vite's development and preview servers are not production hosting servers.

MCP clients can read, edit, import, and delete goals. Connect only clients you trust.
The MCP process also serves the built app on loopback port 4173 unless
`GOAAL_APP_SERVER=0` is set. Back up your workspace before importing or deleting data.

Only the current main branch is maintained. No response-time guarantee is offered.

## Reporting a vulnerability

Use GitHub's **Security → Report a vulnerability** when private reporting is enabled.
Do not include exploit details, credentials, saved workspaces, or private data in public issues.
If private reporting is unavailable, open an issue asking the maintainer to provide a
private contact method, without describing the vulnerability publicly.

Include the affected version, steps to reproduce with sample data, expected impact,
and a possible fix if you have one.
