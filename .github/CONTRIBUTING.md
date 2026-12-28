# Contributing to Goaal

Bug reports, fixes, documentation, and small improvements are welcome.

## Get started

1. Fork the project on GitHub and clone your fork.
2. Use Node.js 24 for development (`nvm use` reads `.nvmrc`). The server runs on Node.js 22.13 or newer.
   Install Rust with [rustup](https://rustup.rs) for the `goaal` command.
3. Run `npm ci`.
4. Run `npm run build` and `npm run build:rust`, then `npm start` for the local server and web app. Stop it with `npm stop`.
   Use `npm run dev` for live interface changes. The `goaal` command is `target/release/goaal`.
   It finds this folder's server after the first `npm start`, or with `GOAAL_SERVER=packages/server/src/local/start.ts`.
5. Make a branch for your change.

## Before opening a pull request

Run `npm run build:rust` and `npm run test:server` for server and CLI changes. For full checks, install Chromium with
`npx playwright install chromium` and run `npm run check`. This runs the type check, the build, server tests, and browser tests.
Browser tests start their own server on port 4175 (set `PLAYWRIGHT_PORT` to change it) and use a fresh `.test-data/run-<port>/` folder each run;
server tests use temporary folders. Keep your real workspace in `data/`.
On Linux, `npx playwright install --with-deps chromium` installs browser dependencies.

Keep changes focused. Explain the problem, the change, and how you checked it.
For UI changes, include a screenshot made with sample goals, never private goals.
Add or update tests for behavior changes where they catch a real failure.

Do not commit saved workspaces, backups, credentials, generated builds, or local
agent settings. Keep `package-lock.json` updated when dependencies change.
The code is TypeScript (Node.js runs `.ts` files directly), Vue 3 for the app, and Rust for the command.
Run `npm run typecheck`, and match the style of the file you edit.

## Reporting problems

Use the bug report template with steps to reproduce and your browser and Node versions.
For feature ideas, describe the problem you want to solve before proposing a design.
Discuss large changes in an issue before starting them.

For security problems, follow [SECURITY.md](SECURITY.md). Everyone taking part follows the
[Code of Conduct](../CODE_OF_CONDUCT.md): keep discussions respectful, focus feedback on the work,
and do not post other people's private information.

Chat storage uses strict schemas in `packages/server/src/models/chat-schema.ts`. After changing its
shape, update `packages/server/protocol/chat-protocol.json`.
Chat tests use temporary workspaces and never change live conversations.
