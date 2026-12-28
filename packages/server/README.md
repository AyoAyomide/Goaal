## About

Goaal's server. It keeps the goals and runs the AI tools. The web app, the `goaal` command and AI agents all
use it.

**It is one server, and its settings say how it runs.** All of them are in [`.env.example`](.env.example).

| | Without sign-in (`GOAAL_AUTH=none`) | With sign-in (`GOAAL_AUTH=openid`) |
| --- | --- | --- |
| For | One person, on this computer | Many people, each with their own goals |
| Runs on | Node.js | Node.js or Cloudflare |
| Goals are in | `goaal.db` in the data folder, for now | The control and shard databases |
| Files are in | The data folder | A folder, or R2 on Cloudflare |
| Has | Everything | Goals, tasks, notes, files, agent chats and work. No sharing yet |

It refuses to start when other computers could reach it without sign-in, or when a setting is missing or wrong.

**With sign-in, it is not ready for use yet.** `packages/auth` and the web app's sign-in are not built.

## How the code is split

| Place | What it does |
| --- | --- |
| `src/config.ts` | Reads and checks every setting |
| `src/app.ts` | The server: puts the checks, the routes and the web app together |
| `src/access/` | Who may ask: `this-computer.ts` without sign-in, `signed-in.ts` and `token.ts` with it |
| `src/routes/` | The `/api` routes. `goalRoutes.ts`, `fileRoutes.ts` and `chatRoutes.ts` are the same with and without sign-in |
| `src/models/`, `src/shared/`, `src/tools/` | The goal rules, tables and AI tools |
| `src/models/gateway.ts` | The only way to the goals with sign-in |
| `src/node/` | Starts it on Node.js, and what needs a computer's disk: pairing, sharing, commands |
| `src/cloudflare/` | Starts it on Cloudflare, and opens Cloudflare's SQLite and R2 |

Keep goal rules, routes and checks out of `node/` and `cloudflare/`.

## The databases

With sign-in there are two kinds of SQLite database. People and teams are rows in them.

| Database | Holds |
| --- | --- |
| Control: `control.db` | People, sign-ins, workspaces, members, and which shard has each workspace |
| Shard: `shard_0.db`, `shard_1.db`, ... | The goals of many workspaces. Every shard has the same tables |

On Cloudflare each of them is a Durable Object.

- `src/models/gateway.ts` asks the control database about every request: who this is, their role, and where the
  workspace is. Then it asks that shard. Never use a shard in another way.
- Every question to a shard names the workspace.
- To grow, raise `GOAAL_SHARDS`. New workspaces go to the shard with the fewest. Moving one is not built yet.
- A deleted goal is hidden at once, and removed after 30 days. Only the newest 100 are kept.
- The chats and the work on tasks go with their goal: a deleted goal keeps them, read-only, and gets them back when
  it returns.

## Files

Text files are inside their goal. An image is stored apart, and the goal has its name: the SHA-256 of its bytes.
This is how it works with sign-in:

- `GOAAL_FILES` says where images are: a folder on Node.js, `r2` on Cloudflare. Each is at
  `<workspace ID>/<SHA-256>`. So workspaces never share one, and a workspace that moves to another shard keeps them.
- The shard knows which images a workspace has (`files`), and which tasks show them (`attachments`).
- A workspace can store 100 MB of images (`GOAAL_MAX_FILES_MB`). An image can be 1 MB.
- A goal can only get an image that its workspace has stored.
- Once a day, images are removed that nothing used for 24 hours. Earlier versions and deleted goals that are still
  kept count as use.

## Routes with sign-in

Every route except `info` needs `Authorization: Bearer <token>`. Errors are `{ error }`.

| Route | Answer |
| --- | --- |
| `GET /api/info` | `{ app, apiVersion, signIn: true }` |
| `GET /api/workspace` | `{ revision, workspace }` |
| `PUT /api/workspace` | The saved goals. 409: someone saved first, with what is saved |
| `GET /api/goal-history?goalId&version?` | The earlier versions of a goal, or one of them |
| `POST /api/attachments` | Stores an image, sent as `application/octet-stream`: `{ sha256, size }` |
| `GET /api/attachments/<sha256>` | The image. 404: this workspace does not have it |
| `GET /api/chats?goalId&limit?&post?&search?` | The agent chats of a goal, or part of them |
| `POST /api/chats` | `{ reopened }`: the user sent a task back from Review |
| `GET /api/work?goalId` | `{ work }`: who works on the goal's tasks now |

401: sign in again. 403: the account is closed, or may only look. 413: too large, or over a limit. 422: a goal
has an image that is not stored. 429: too many requests. 503: the sign-in could not be checked, or the goals are being moved.

A goal can be 1.5 MB, and so can the saved progress of one task, because Cloudflare stores at most 2 MB in one value.
A goal can hold 64 MB of chat messages. A user can make 300 requests a minute.
Goals are not end-to-end encrypted: whoever runs the server can read them.

## Run it

```sh
npm start        # from the Goaal folder, after `npm run build`
npm stop
```

As on Cloudflare, without a Cloudflare account:

```sh
npm run cloudflare -w @goaal/server                          # http://127.0.0.1:8790
npm run --silent cloudflare -w @goaal/server -- --token sam   # a sign-in for the test user "sam", for one day
```

## Host it on Node.js

- Put a proxy with HTTPS in front of it. The proxy must also limit requests by address: the server only
  limits each signed-in user.
- Back up `control.db`, every `shard_*.db` and the folder with files (`files` in the data folder), together. Use
  SQLite's own backup, or stop the server first. Copy the files last. With sign-in, the server makes no copies itself.
- Run one server for each data folder.

## Tests

`tests/goal-suite.ts` and `tests/chat-suite.ts` run in three setups: on Node.js without sign-in, on Node.js with it, and on Cloudflare's
runtime. Put a test there when it is about goals, chats or sign-in.

```sh
npm run test:server                                  # from the Goaal folder: Node.js
npm run cloudflare:typecheck -w @goaal/server
npm run cloudflare:test -w @goaal/server
```
