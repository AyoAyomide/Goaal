## About

Goaal's server. It keeps the goals and runs the AI tools. The web app, the `goaal` command and AI agents all
use it.

**It is one server, and its settings say how it runs.** All of them are in [`.env.example`](.env.example).

| | Without sign-in (`GOAAL_AUTH=none`) | With sign-in (`GOAAL_AUTH=openid`) |
| --- | --- | --- |
| For | One person, on this computer | Many people, each with their own goals |
| Runs on | Node.js | Node.js or Cloudflare |
| Goals are in | `goaal.db` in the data folder | One SQLite database for each user |
| Has | Everything | Goals, tasks and notes. No files, chats or sharing yet |

It refuses to start when other computers could reach it without sign-in, or when a setting is missing or wrong.

**With sign-in, it is not ready for use yet.** `packages/auth` and the web app's sign-in are not built.

## How the code is split

| Place | What it does |
| --- | --- |
| `src/config.ts` | Reads and checks every setting |
| `src/app.ts` | The server: puts the checks, the routes and the web app together |
| `src/access/` | Who may ask: `this-computer.ts` without sign-in, `signed-in.ts` and `token.ts` with it |
| `src/routes/` | The `/api` routes. `goalRoutes.ts` is the same with and without sign-in |
| `src/models/`, `src/shared/`, `src/tools/` | The goal rules, tables and AI tools |
| `src/node/` | Starts it on Node.js, and what needs a computer's disk: pairing, sharing, commands |
| `src/cloudflare/` | Starts it on Cloudflare, and opens Cloudflare's SQLite |

Keep goal rules, routes and checks out of `node/` and `cloudflare/`.

## Routes with sign-in

Every route except `info` needs `Authorization: Bearer <token>`. Errors are `{ error }`.

| Route | Answer |
| --- | --- |
| `GET /api/info` | `{ app, apiVersion, signIn: true }` |
| `GET /api/workspace` | `{ revision, workspace }` |
| `PUT /api/workspace` | The saved goals. 409: someone saved first, with what is saved |
| `GET /api/goal-history?goalId&version?` | The earlier versions of a goal, or one of them |

401: sign in again. 413: too large, or over a limit. 422: has files. 429: too many requests. 503: the sign-in
could not be checked.

A goal can be 1.5 MB, because Cloudflare stores at most 2 MB in one value. A user can make 300 requests a minute.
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
- Back up the whole `users/` folder in the data folder. With sign-in, the server makes no copies itself.
- Run one server for each data folder.

## Tests

`tests/goal-suite.ts` runs in three setups: on Node.js without sign-in, on Node.js with it, and on Cloudflare's
runtime. Put a test there when it is about goals or sign-in.

```sh
npm run test:server                                  # from the Goaal folder: Node.js
npm run cloudflare:typecheck -w @goaal/server
npm run cloudflare:test -w @goaal/server
```
