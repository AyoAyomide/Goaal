## About

The hosted Goaal server, for people who install nothing. It runs on Cloudflare Workers and keeps the goals of
each signed-in user. It follows the same goal rules as Goaal on a computer (`../models/goal-rules.ts`) and
answers the same `/api` addresses. Both use [Hono](https://hono.dev) for their routes (`../routes/router.ts`).

**It is not live yet.** Do not deploy it before a sign-in service is ready: without one it refuses every request.

- **One database per user.** Each user has their own Durable Object with SQLite, named after the user ID in
  their sign-in. Only the Worker can reach it.
- **Goals, tasks and notes only.** No files, agent chats or sharing yet. Saving a goal with files is refused.
- **Not end-to-end encrypted.** Whoever runs the server can read the goals.

| File | What it does |
| --- | --- |
| `index.ts` | The Worker: allowed web apps, request limits, sign-in, then the user's own object |
| `token.ts` | The only place that decides who a request is from |
| `user-goals.ts` | The Durable Object: the routes and the tools that agents use |
| `goal-repository.ts` | Reads and saves goals, one change at a time |
| `database.ts` | Cloudflare's SQLite, in the form the goal tables use |
| `failed.ts` | Errors in the log, without their text |

## Routes

Every route except `info` needs `Authorization: Bearer <token>`. Errors are `{ error }`.

| Route | Answer |
| --- | --- |
| `GET /api/info` | `{ app, hosted: true, apiVersion }` |
| `GET /api/workspace` | `{ revision, workspace }` |
| `PUT /api/workspace` | The saved goals. 409: someone saved first, with what is saved |
| `GET /api/goal-history?goalId&version?` | The earlier versions of a goal, or one of them |

401: sign in again. 413: too large, or over a limit. 422: has files. 429: too many requests. 503: the sign-in
could not be checked.

`UserGoals.callTool(name, args)` runs one goal, task or note tool for an agent. The MCP server will use it.

## Settings

All are vars in [wrangler.jsonc](../../wrangler.jsonc).

| Name | Meaning |
| --- | --- |
| `AUTH_ISSUER`, `AUTH_AUDIENCE` | Who signs the sign-in tokens, and for which app |
| `AUTH_KEYS_URL` or `AUTH_KEYS` | The public keys (JWKS) that prove a token: an address, or the JSON itself |
| `ALLOWED_ORIGINS` | The web apps that may call it, such as `https://goaal.app`, separated by commas |
| `MAX_GOALS`, `MAX_TASKS`, `MAX_BODY_MB` | Limits for each user: 100, 5000 and 8 |

A goal can be 1.5 MB, because Cloudflare stores at most 2 MB in one value. A user can make 300 requests a minute.

## Run on this computer

From the Goaal folder, after `npm ci`. It needs no Cloudflare login:

```sh
npm run hosted -w @goaal/server                          # http://127.0.0.1:8790
npm run --silent hosted -w @goaal/server -- --token sam   # a sign-in for the test user "sam", for one day
```

## Tests

```sh
npm run hosted:typecheck -w @goaal/server
npm run hosted:test -w @goaal/server
```

`tests/goal-tools-scenario.ts` calls every goal tool. Goaal on a computer and the hosted server must both give the
answers in `tests/goal-tools-scenario.json`.

## Deleted goals

Deleting a goal also deletes its history. Cloudflare can take a whole Durable Object back to a moment in the
last 30 days (point-in-time recovery), but nothing here uses that yet.
