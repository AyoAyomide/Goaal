# Security

## Scope

Goaal supports both local mode and hosted or self-hosted cloud deployments:

- **Local mode:** Runs a single local workspace on `127.0.0.1` without accounts or login on the
  storage API. Anyone who can reach that local API can read and edit the workspace. What the
  `goaal` command asks the local server requires a private control token, saved for your user
  only, and is refused to browser pages. Development and preview commands bind to localhost by
  default; Vite's development and preview servers are not production hosting servers. If you
  expose a local instance to a network, put access control and HTTPS in front of it first.
- **Hosted and self-hosted mode:** Includes user accounts, email/password and Google OpenID
  authentication (`packages/auth`), guest sessions, multi-user workspaces with invites and
  role-based access controls, and OAuth or token-based access for connected apps, CLI sessions,
  and MCP clients (`packages/server` and `packages/app`).
- **Browser sessions:** The refresh token is in an `HttpOnly` cookie that no script can read. The
  short-lived access token is in the browser's storage. Live updates open with a ticket that
  works once, for a few seconds.
- **Downloads:** The installers check a SHA-256 checksum. Once `RELEASE_KEY` is set in them, they
  also check that the release is signed: see `docs/releasing.md`.
- **Encrypted relay sharing:** Shared goals synced through `packages/relay` use client-side
  end-to-end encryption so the relay only handles ciphertext and room membership metadata.

MCP clients and connected apps can read, edit, import, and delete goals within their granted
scope. Connect only clients you trust, and back up your workspace before importing or deleting data.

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
