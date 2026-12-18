# Contributing to Goaal

Bug reports, fixes, documentation, and small improvements are welcome.

## Get started

1. Fork the project on GitHub and clone your fork.
2. Use Node.js 24 (`nvm use` if you use nvm).
3. Run `npm ci`.
4. Run `npm run build`, then `npm start` for the background app and web preview.
   Use `npm run dev` for live interface changes. Stop the background app with
   `npm run cli -- stop`.
5. Make a branch for your change.

## Before opening a pull request

Run `npm run test:server` for CLI changes. For full checks, install Chromium with
`npx playwright install chromium` and run `npm run check`. This runs server tests, builds the app, and runs browser tests.
Browser tests start their own server on port 4175 and use `.test-data/`;
server tests use temporary folders. Keep your real workspace in `data/`.
On Linux, `npx playwright install --with-deps chromium` installs browser dependencies.

Keep changes focused. Explain the problem, the change, and how you checked it.
For UI changes, include a screenshot made with sample goals, never private goals.
Add or update tests for behavior changes where they catch a real failure.

Do not commit saved workspaces, backups, credentials, generated builds, or local
agent settings. Keep `package-lock.json` updated when dependencies change.
Use plain JavaScript ES modules and match the style of the file you edit.

## Reporting problems

Use the bug report template with steps to reproduce and your browser and Node versions.
For feature ideas, describe the problem you want to solve before proposing a design.
Discuss large changes in an issue before starting them.

For security problems, follow [SECURITY.md](SECURITY.md). Keep discussions respectful,
focus feedback on the work, and do not post other people's private information.

Chat storage uses strict schemas in `cli/server/chat-schema.ts`. After changing its
shape, run `node cli/scripts/generate-chat-schema.mjs` and update the protocol/examples.
Chat tests use temporary workspaces and never change live conversations.
