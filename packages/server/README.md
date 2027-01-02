## About

Goaal's server. It keeps the goals and runs the AI tools. The web app, the `goaal` command and AI agents all
use it.

**It is one server, and its settings say how it runs.** All of them are in [`.env.example`](.env.example).

| | Without sign-in (`GOAAL_AUTH=none`) | With sign-in (`GOAAL_AUTH=openid`) |
| --- | --- | --- |
| For | One person, on this computer | Many people, each with their own goals. Guests too |
| Runs on | Node.js | Node.js or Cloudflare |
| Goals are in | The control and shard databases | The same |
| Files are in | A folder | A folder, or R2 on Cloudflare |
| Has | Everything | The same, without settings of its own |

It refuses to start when other computers could reach it without sign-in, or when a setting is missing or wrong.

**With sign-in, it is not ready for use yet.** The sign-in service is in [`packages/auth`](../auth/README.md), and the web
app has the screens (`GOAAL_SIGN_IN_URL` in `packages/app/.env.example`). goaal.app does not use them yet, and nobody has
tested them with the real Firebase.

## How the code is split

| Place | What it does |
| --- | --- |
| `src/config.ts` | Reads and checks every setting |
| `src/app.ts` | The server: puts the checks, the routes and the web app together |
| `src/access/` | Who may ask: `this-computer.ts` without sign-in, `signed-in.ts` and `token.ts` with it. `apps.ts` lets apps such as ChatGPT ask for access |
| `src/routes/` | The `/api` routes. `/api/call` is for the `goaal` command online. `goalRoutes.ts`, `fileRoutes.ts` and `chatRoutes.ts` are the same with and without sign-in |
| `src/models/`, `src/shared/`, `src/tools/` | The goal rules, tables and AI tools |
| `src/models/gateway.ts` | The only way to the goals with sign-in |
| `src/node/own-goals.ts` | The goals of the one person without sign-in, in the same databases |
| `src/node/move-old-data.ts` | Moves the goals of Goaal 2.0 and older to these databases, once. `src/models/old-data/` reads them |
| `src/node/` | Starts it on Node.js, and what needs a computer's disk: sharing, commands |
| `src/cloudflare/` | Starts it on Cloudflare, and opens Cloudflare's SQLite and R2 |

Keep goal rules, routes and checks out of `node/` and `cloudflare/`.

## The databases

There are two kinds of SQLite database. People and teams are rows in them. Without sign-in there is one person
with one workspace, and everything else is the same.

| Database | Holds |
| --- | --- |
| Control: `control.db` | People, sign-ins, connected apps, workspaces, who is in them and what they may do, invites, and which shard has each workspace |
| Shard: `shard_0.db`, `shard_1.db`, ... | The goals of many workspaces. Every shard has the same tables |

On Cloudflare each of them is a Durable Object.

- `src/models/gateway.ts` asks the control database about every request: who this is, their role, and where the
  workspace is. Then it asks that shard. Never use a shard in another way.
- Every question to a shard names the workspace.
- To grow, raise `GOAAL_SHARDS`. New workspaces go to the shard with the fewest. To make room in a full shard,
  move a workspace: see below.
- A deleted goal is hidden at once, and removed after 30 days (`GOAAL_DELETED_DAYS`). Only the newest 100 are kept
  (`GOAAL_MAX_DELETED_GOALS`).
- Each goal keeps its last 20 earlier versions (`GOAAL_MAX_VERSIONS`). Most of them are in files: see [History](#history).
- With sign-in, all goals of a workspace together can be 7.2 MB, without images: 90% of `GOAAL_MAX_BODY_MB`. The web
  app sends them all when it saves, so with more, people could not even delete anymore.
- With sign-in, a workspace can store 100 MB of goals and chats together (`GOAAL_MAX_DATA_MB`). Deleted goals
  count too, and so does history that is not in files yet. The database counts it by itself, in `shard_workspaces.data_bytes`. On disk it can be more, because of
  the text search and the indexes. When it is full:
  1. History that is not in files yet is removed: the oldest versions of the goal that has the most.
  2. Then the goals that were deleted first are removed for good, with their chats.
  3. Only then new goals, tasks, chats and images are refused, with a 413 that says why. People can still read, edit,
     delete and finish work. Edits can go 5% over the limit.
- The chats and the work on tasks go with their goal: a deleted goal keeps them, read-only, and gets them back when
  it returns.

## Apps such as ChatGPT and Claude

With `GOAAL_MCP_URL`, people give an app one address, and need no key. At goaal.app that is `https://mcp.goaal.app/mcp`.
It is OAuth, as MCP describes it (`src/access/apps.ts`):

1. The app gets a 401 from `/mcp`. It names a file under `/.well-known/`, which has the other addresses.
2. The app says its name and where people go back to, at `/oauth/register`. Nothing is stored: the ID it gets holds both.
3. It sends the person to `/oauth/authorize`, and that leads to the web app. The card there shows the name and the site that
   gets the access. Someone without goals can start as a guest first.
4. After **Allow**, the app gets a code that works once, for 5 minutes, and only with the secret of that app.
5. It changes the code for access at `/oauth/token`. That works for an hour (`GOAAL_APP_ACCESS_MINUTES`), and the app
   renews it there. An app that did not do so for 90 days must ask again (`GOAAL_APP_DAYS`).

- There is one scope, `goals`, and every app gets it. Apps such as ChatGPT expect a server to name it.
- Each app has access of its own, to one workspace, at `/mcp` and `/api/call` only. The control database has hashes only.
- Each renewal gives a new token. When an old one is used again after 2 minutes, someone else may have it, so the access
  of that app ends.
- Someone can remove one app, or all, under **More > Settings > MCP / CLI**. It stops at its next request.
- The apps of a guest end with the guest. When the guest signs in, they stay, with access to the goals of the guest only.
  In an account that has goals already, those goals become a workspace then.
- The name and address of an app also decide what it is called in Members, in chats and on tasks (`src/shared/known-agents.ts`).
  A known name counts only with the address of that app. An agent with a key says its name when it connects. It gets that
  name back as the ID of its session, so nothing is stored for a session. See [agent-chat.md](../../docs/agent-chat.md#names-and-groups).
- An app can go back to an `https://` address, to a program on the same computer, or to Cursor, VS Code or Windsurf.
- The web app must be at the top of its address, not in a folder.

## Guests

With sign-in on, people can also start without one. A guest is a user with an end date, in the same tables as
everyone else.

- `POST /api/guest` makes one, and answers with a token. It works like a sign-in token, for the guest and for their
  agents. The control database keeps only its hash.
- The web app makes another token for AI agents, with `POST /api/agents`. It only works at `/mcp`, and a new one ends the
  one before.
- The goals of a guest are deleted when nobody used them for 7 days (`GOAAL_GUEST_DAYS`). The date moves at most once
  a day, so they can stay up to a day longer. After that date the token stops at once, and the goals are
  removed within a day, with their files, chats and history.
- A guest can also delete everything at once, with `DELETE /api/account`. The token stops first. What can't be removed
  right then, such as when R2 doesn't answer, goes within a day. Cloudflare can still bring a database back to an earlier
  time for 30 days.
- Someone who signed in can do the same. Their sign-in token can still be valid for some minutes, so their ID stays for a
  day, without any goals, to refuse it. `packages/auth` asks for this when someone deletes their account.
- A guest can keep less than a user: `GOAAL_GUEST_MAX_GOALS`, `GOAAL_GUEST_MAX_TASKS`, `GOAAL_GUEST_MAX_DATA_MB`,
  `GOAAL_GUEST_MAX_HISTORY_MB` and `GOAAL_GUEST_MAX_FILES_MB`. Goals and chats together can be 2 MB, history 5 MB and
  files 10 MB. One address can have about 80 guests at once, so all of them full take about 1.4 GB at most, and less
  than 200 MB of that is in the databases. With a longer `GOAAL_GUEST_DAYS` there can be more guests at once.
- One address can start 10 guests a day (`GOAAL_GUESTS_PER_ADDRESS`). The database keeps a hash of the address
  until the day is over, and never the address itself.
- When a guest signs in, the web app sends the guest's token to `POST /api/guest/keep`, before anything else:

  | Who signs in | What happens |
  | --- | --- |
  | Someone new | The guest becomes a user. The goals stay where they are |
  | Someone with an account | The goals move to the drafts of the account, with their files, chats and history |
  | The same, but the goals can't move | They become a workspace with the name "Guest goals" |

  Goals can't move when there would be too many in the drafts, or when one of them is shared by code. Someone who has an
  account doesn't get the sample goal that everyone starts with, unless they changed it, shared it or connected an app.

  When a workspace is needed and the account has 5 already (`GOAAL_MAX_WORKSPACES`), the answer is 413, and the guest keeps
  the goals and the token.

  The guest's token ends, so agents with a key need a new one. It is fine to ask twice.

## Files

Small text files (up to 256 KB) are inside their goal. Binary files and larger text files are stored apart, and the goal has their name: the SHA-256 of their bytes.

- `GOAAL_FILES` says where files are: a folder on Node.js, `r2` on Cloudflare. Each is at
  `<workspace ID>/<SHA-256>`. So workspaces never share one, and a workspace that moves to another shard keeps them.
- The shard knows which files a workspace has (`files`), and which tasks show them (`attachments`).
- With sign-in, a workspace can store 100 MB of files (`GOAAL_MAX_FILES_MB`), and a guest can store 10 MB (`GOAAL_GUEST_MAX_FILES_MB`). One file can be 10 MB (`GOAAL_MAX_FILE_MB`). One person can have 100 open upload links in a workspace (`GOAAL_MAX_UPLOAD_LINKS`).
- A goal can only get a file that its workspace has stored.
- Once a day, files are removed that nothing used for 24 hours. Earlier versions and deleted goals that are still
  kept count as use.

## History

Earlier versions of goals take the most space, and people rarely open them. So they go from the database to files, at
`<workspace ID>/history/<name>`, in the same folder or bucket as the images. The database keeps the list.

- A save puts the old version in the database, in the same step as the goal. It never waits for a file. A background job
  writes the file 10 minutes later (`GOAAL_HISTORY_DELAY_MINUTES`), and only then clears the copy in the database.
- When a file can't be written, the version stays in the database, and the job tries again later. Opening and
  restoring a version works in both places.
- With sign-in, a workspace can store 100 MB of history (`GOAAL_MAX_HISTORY_MB`), in files or not. Over that, the
  goal with the most history loses its oldest versions first. It never stops a save.
- The file of a version that is removed goes the next time the job runs. On Node.js it stays as long as there is a daily copy of the
  database that can still name it (`GOAAL_BACKUPS`).
- If you go back to an older copy of a database in another way, such as Cloudflare's point-in-time recovery, versions that were removed
  since then are in the list, but can't be opened.

## Older data

The first start without sign-in moves `goaal.db`, or the files of Goaal 1.x, to these databases:

1. Copy everything old to `backups/before-shards-<date>/`, and read it from there.
2. Put it in a shard in one step, and compare it with what was read.
3. Name it in the control database. Only this switches over.
4. Remove the old files, and write a `workspace.json` that older versions refuse.

If one of the first three steps fails, the old files stay in use, and the next question about the goals tries
again. The 30 days of a goal that was deleted before begin on the day of the move.

`backups/` also gets a copy of each database before the first save of a day (`GOAAL_BACKUPS`), and all goals as JSON
before a save that deletes something. Copy such a JSON file over `workspace.json` to go back to it.

### Move a workspace to another shard

`gateway.moveWorkspace(workspaceId, shardId)` does it (`src/models/move.ts`). No route can reach it. While it
runs, everyone in that workspace gets a 503. Other workspaces go on.

1. The control database and the old shard close the workspace.
2. Every table with a `workspace_id` is copied, a few MB at a time. Then the count and a hash of the rows are
   compared. If they differ, the copy is removed and people go on with the original.
3. The control database points to the new shard, and the old shard removes its rows.

It can stop anywhere. The `moves` table has every move that is not finished. Node.js finishes them when the server
starts and once a day, and Cloudflare an hour after they began.

On Node.js, stop the server and run this from the Goaal folder. In the npm package it is `server/move-workspace.js`:

```sh
node packages/server/scripts/move-workspace.ts --data-dir <folder> --workspace <id> --to shard_1
```

On Cloudflare there is no command for it yet.

A new shard table needs nothing for this, if it has a `workspace_id` and all its rows can be copied as they are. A
table with one `INTEGER PRIMARY KEY` gets new numbers in the same order, so no other table may refer to them. The
text search is made again from the goals.

## News for open pages

An open page has one WebSocket, `GET /api/news`, and does not ask on a timer. `src/models/news.ts` has the messages.

- After a save, the shard sends the numbers of the goals, the chats and the sharing, and never any text. The page compares them with
  what it has, and gets only the part that changed. So a missed message does no harm: the next one says it all.
- The page of the change itself gets the message too, and asks nothing, because it knows that number already.
- Changes that come quickly go out together (`GOAAL_NEWS_WAIT_MS`). While they keep coming, the messages get rarer, down to
  one every 5 seconds (`GOAAL_NEWS_LONGEST_WAIT_SECONDS`).
- A browser can't send its sign-in in a header with a socket. So a page first asks `POST /api/news/ticket` for a ticket, and
  sends that in `Sec-WebSocket-Protocol`. It works once, for some seconds (`GOAAL_SOCKET_TICKET_SECONDS`), and the control
  database has only its hash. The `goaal` command sends `Authorization`, as it does everywhere.
  Only pages of the server itself and of `GOAAL_ALLOWED_ORIGINS` get a socket.
- A socket ends when the goals are deleted or move to another shard, when a guest signs in, and when the sign-in token does.
  It never lasts longer than 12 hours (`GOAAL_SOCKET_HOURS`). The page connects again by itself.
- On Cloudflare the sockets hibernate: the shard sleeps while nothing happens. So never keep a timer running in a shard.
- Without a socket (`GOAAL_SOCKETS=0`, too many tabs, or a network that blocks them), the page asks every few seconds.
- A proxy in front of Node.js must pass WebSockets on.

## Shared goals with sign-in

- All shared goals go through one relay, `GOAAL_RELAY_URL`. The server never calls an address that someone gives it, so a
  code for another relay is refused. Without a relay, goals can't be shared.
- The keys are in the shard, next to the goals. So people who run the server can read shared goals, as all others there.
- The relay tells the server when others change a shared goal that someone here has open. It sends a random code of this
  server for that share (`share_codes`), with no names and no goal text, to `POST /api/shares/changed`. The server then asks
  the relay for the change. A made-up code does nothing.
- A relay that can't do that gets asked: before someone reads, at most every 8 seconds (`GOAAL_SHARE_SYNC_SECONDS`), and
  after a change. The relay keeps what others sent until then.
- When a guest's goals are deleted, sharing them ends. The others keep their copy, and see why it doesn't sync anymore.
- A shared goal can be 8 MB with its images (`GOAAL_MAX_SHARE_MB`).
- At goaal.app, the server reaches the relay through the binding `RELAY`, and the relay refuses everyone else. The package
  for your own server doesn't have that binding: run a relay (`packages/relay`), and set its address.

## Routes with sign-in

Every route except `info` and `guest` needs `Authorization: Bearer <token>`: a token of the sign-in service, or of a guest.
Errors are `{ error, code? }`.

A request is about someone's drafts, unless the header `Goaal-Workspace` has the ID of a workspace: see [Workspaces](#workspaces).
Every answer about goals has the header `Goaal-Access`: `owner`, `read write`, `read` or `write`.

| Route | Answer |
| --- | --- |
| `GET /api/info` | `{ app, apiVersion, signIn: true, guests, guestDays, relay, mcp, signInUrl, workspaces: true }`. `guests`: whether people can start without a sign-in. `guestDays`: for how long goals are kept that no guest uses. `relay`: the relay of shared goals, or null. `mcp`: where apps connect, or null. `signInUrl`: the sign-in service (`GOAAL_AUTH_URL`), or null |
| `POST /api/guest` | A new guest: `{ token, expiresAt }`. 429: too many from this address today |
| `POST /api/guest/keep` | `{ token }`, the one of the guest, sent with a sign-in -> `{ kept: true }` |
| `GET /api/account` | `{ guest, expiresAt, workspaces: [{ id, name, role }] }`. `expiresAt`: when a guest's goals are deleted. The first workspace is the one that is used without the header |
| `DELETE /api/account` | Deletes a guest, or someone who signed in, now and with everything they stored: `{ deleted: true }`. 403 for the `goaal` command of someone who signed in |
| `GET /api/agents` | `{ since }`: since when AI agents have access, or null |
| `POST /api/agents` | `{ token }`: new access for agents, instead of the one before. It is shown only now |
| `DELETE /api/agents` | Ends it: `{ ended: true }` |
| `GET /api/apps` | `{ apps: [{ id, name, host, workspace, since, usedAt }] }`: the connected apps, each with the only workspace that it can use |
| `POST /api/apps` | `{ request }`, what the app asked for -> `{ url }`: allows the app. The page then goes to that address |
| `DELETE /api/apps/<id>` | Removes an app: `{ ended: true }`. Without an ID: all of them |
| `GET /api/workspaces` | `{ workspaces: [{ id, name, kind, role, read, write, people, goals }], max }`, drafts first. `max`: how many someone can make |
| `POST /api/workspaces` | `{ name }` -> `{ workspace }` |
| `PUT /api/workspaces/<id>` | `{ name }` -> `{ workspace }`: a new name |
| `DELETE /api/workspaces/<id>` | `{ name }`, its name typed again -> `{ deleted: true }`. Everything in it is gone |
| `GET /api/workspaces/<id>/people` | `{ me, people: [{ id, name, role, read, write, joinedAt }], invites }`. Only the owner gets the invites |
| `PUT /api/workspaces/<id>/people/<person>` | `{ read?, write? }` from the owner, or `{ name }` of yourself |
| `DELETE /api/workspaces/<id>/people/<person>` | The owner removes someone, or someone leaves |
| `POST /api/workspaces/<id>/invites` | `{ read, write, name }` -> `{ id, code, expiresAt }`. The code is shown only now |
| `DELETE /api/workspaces/<id>/invites/<id>` | Ends an invite |
| `POST /api/invites/look` | `{ code }` -> `{ workspace, from, read, write, expiresAt }`. Only for someone who signed in, else 401 |
| `POST /api/invites/accept` | `{ code, name }` -> `{ workspace }` |
| `POST /api/goals/move` | `{ from, to, goals, folderId? }` -> `{ moved }` |
| `POST /mcp` | MCP for AI agents, over Streamable HTTP, with the token from `POST /api/agents`, or that of a connected app |
| `GET /api/workspace` | `{ revision, workspace }`. `workspace` is `{ tabs, folders? }`: see [Folders](#folders) |
| `GET /api/workspace?since=<revision>` | Only what changed after it: `{ revision, since, order, changed, folders? }`. `order` has the ID of every goal, so one that is missing was deleted. The full answer when the server can't tell |
| `PUT /api/workspace` | The saved goals. 409: someone saved first, with what is saved |
| `GET /api/goal-history?goalId&version?` | The earlier versions of a goal, or one of them |
| `POST /api/attachments` | Stores an image, sent as `application/octet-stream`: `{ sha256, size }` |
| `GET /api/attachments/<sha256>` | The image. 404: this workspace does not have it |
| `GET /api/chats?goalId&limit?&post?&search?` | The chats of a goal, or part of them, and `maxMessageLength` |
| `POST /api/chats` | `{ goalId, post: { id, body, replyTo? } }`: a person writes to the whole goal, or comments under a post. The same `id` is saved once. Or `{ goalId, sendBack }`: the user sent a task back from Review |
| `GET /api/work?goalId` | `{ work }`: who works on the goal's tasks now |
| `GET /api/shares` | The shared goals: `{ relay, shares, notices, defaultName }` |
| `POST /api/shares` | `{ action }`: `create`, `join`, `members`, `remove`, `profile`, `chats`, `stop`, `leave` or `dismiss` |

401: sign in again, or the goals of this guest were deleted. 403: the account is closed, or this person may not do this. 413: too large, or over a limit. 422: a goal
has an image that is not stored. 429: too many requests. 503: the sign-in could not be checked, or the goals are being moved.

A goal can be 1.5 MB, and so can the saved progress of one task, because Cloudflare stores at most 2 MB in one value.
A goal can hold 64 MB of chat messages. A message of a person can have 10,000 characters (`GOAAL_MAX_MESSAGE_LENGTH`), and one person can write 30 a minute in a goal (`GOAAL_MESSAGES_PER_MINUTE`). A user can make 300 requests a minute.
Goals are not end-to-end encrypted: whoever runs the server can read them.

## Workspaces

Everything starts in Drafts, for guests and for new users. Someone who signed in can invite people to their Drafts, and those see
all goals in it. For only a few people, they make a workspace. Drafts work as a workspace does, but have no folders, and can't be
renamed or deleted. A guest signs in before inviting anyone, and keeps the goals.

- Each person in a workspace may read, write, or both. **Writing does not include reading.** The owner may do everything, and
  sets this for the others.
- The gateway asks the control database at every request. So a change counts from the next one, in the web app, for agents and
  apps, and for the `goaal` command. An upload link is checked again when the file comes.
- Someone who may only write uses the tools, at `/mcp` or `/api/call`. They get IDs back, and nothing that is in the goals. An
  error doesn't say why either (`src/tools/rights.ts`).
- Only the owner can delete goals and folders, move goals out, and share a goal by code. When a save of someone else lacks a
  goal, the server puts it back.
- An agent, an app or a command never gets more than its person. An app can use one workspace. A key for agents and the
  `goaal` command can use all of them, with the header. Only the web app can invite and remove people.
- **Each connected computer and app, and the key for agents, can have less than its person**, in each place: read, write or both
  (`src/models/sqlite/connection-tables.ts`). Without a limit it has what the person has. Every agent and bot on a computer has
  the access of that computer. Only the person can change it, in the web app. To delete goals or share one by code, a computer
  or app needs both. A person can have 200 limits (`GOAAL_MAX_CONNECTION_LIMITS`). A limit belongs to the name of the computer,
  or to the name and host of the app. So it still counts after the computer or app connects again, and after the person leaves a
  place and comes back. Two computers with the same name share it, and a computer with a new name is a new one.
- When a guest signs in, the goals go to the Drafts of the account. When other people are in those Drafts, or have an open
  invite, the goals get a workspace of their own, so nobody sees them by surprise.
- An invite is a code that works once, for 7 days (`GOAAL_INVITE_DAYS`), and only for someone who signed in. The control
  database keeps its hash. A workspace can have 50 people, with the owner and open invites (`GOAAL_MAX_PEOPLE`).
- Goals are saved as the owner sees them. Everyone else is `member/<ID>/...` in them, and the server turns that around for
  each person who looks (`src/models/person-view.ts`). A rule of another person counts for your agents only after you agree
  to it, and so does a task that someone else began.
- Nobody can write in the name of someone else: not in chats and rules, not as the one who did a task or added a file. When
  someone brings back a deleted task, the names of others who worked on it are not there anymore. The same check runs in Drafts
  and while someone is alone, because other people can come later.
- What someone else said last about the work on a task (began it, sent it back, handed it on, let it go on) starts your
  agents only once you agreed. The server remembers who that was (`setBy` in the work of a task), and never shows it.
- A goal of a workspace can also be shared by code. People outside then see other IDs for the people inside, and what they
  send in the name of one of them does not count.
- Someone who leaves loses their access at once. Their name stays on what they wrote. When they delete their account, the
  name goes too.
- A deleted workspace is closed at once, and then cleared with its files, chats and history. What can't be cleared right then
  goes within a day.
- Someone can make 5 workspaces (`GOAAL_MAX_WORKSPACES`), and each has its own limits.

**Moving goals** (`src/models/goal-move.ts`): the goal is copied first, with its files, chats, work and history, and nobody sees
the copy. Then it becomes a normal goal there, and only after that it is removed where it came from. When someone changes the
goal in the meantime, the copy goes and it starts again. So a move can stop anywhere, and asking again finishes it. Someone who is not the owner replaces nothing
there: with the ID of a goal that is there, or was deleted, the answer is 409. When someone changes the goal right at the end, it can stay in
both places. The answer is then 409 with the code `both`.

## Folders

A workspace can have folders, and a goal can be in one of them. Drafts, the goals that belong to no workspace, have none.

- `workspace.folders` is `[{ id, name }]`, in order. `folderId` of a goal in `workspace.tabs` says where it is. Without it, the
  goal is in no folder. `folders` is missing in Drafts, so that is how a page knows.
- A save without `folders` comes from an older Goaal. It leaves the folders, and the goals in them, as they are.
- With `changes`, `folders: true` says that the list of folders changed: a name, the order, a new or a deleted one. Only
  another `folderId` is a change of that goal.
- To delete a folder, a page leaves out the folder and its goals in one save. The goals stay for 30 days, like any deleted
  goal. A goal that someone else put in the folder in the meantime stays in the workspace, without a folder.
- The folder is not part of the goal itself, so whoever you share a goal with does not see it.
- A workspace can have 100 folders (`GOAAL_MAX_FOLDERS`).
- They are in the tables `folders` and `goal_folders` of the shard. A database from before gets these when it is opened.

## Run it

People install it from npm, as `goaal-server`: see [its README there](npm-readme.md). `npm run build:server` makes that package in
`build/goaal-server`: one JavaScript file for each way to start it, with the libraries in it, and the web app.

From the source:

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
  limits each user. Set `GOAAL_ADDRESS_HEADER` to the header in which the proxy writes the address, or all
  guests count as one address.
- Back up `control.db`, every `shard_*.db` and the folder with files (`files` in the data folder), together. Use
  SQLite's own backup, or stop the server first. Copy the files last. With sign-in, the server makes no copies itself.
- Run one server for each data folder.

## Host it on Cloudflare

Live at `https://api.goaal.app`, deployed by Cloudflare Workers Builds from `main` (root directory `packages/server`), in the
same way as the relay. Its settings are in `wrangler.jsonc`. To host your own:

Sign in with `npx wrangler login`. Then, in the Goaal folder, make the package and the bucket for images. Later, only make
the package again.

```bash
npm ci && npm run build
```

```bash
npx wrangler r2 bucket create goaal-files
```

```bash
npx wrangler deploy --config build/goaal-server/wrangler.jsonc --domain api.example.com \
  --var GOAAL_AUTH_ISSUER:https://example.com --var GOAAL_AUTH_AUDIENCE:goaal --var 'GOAAL_AUTH_KEYS:{"keys":[]}' \
  --var GOAAL_ALLOWED_ORIGINS:https://example.com
```

To share goals, add `--var GOAAL_RELAY_URL:https://relay.example.com`, with the address of
[your own relay](../../docs/self-hosting-relay.md).

With this empty list of keys only guests can use the server, and nobody can sign in. With a sign-in service, set
`GOAAL_AUTH_ISSUER`, `GOAAL_AUTH_AUDIENCE` and `GOAAL_AUTH_KEYS_URL` instead.

People are saved under the issuer and their ID there. When the issuer gets another address, also set `GOAAL_AUTH_NAME` to the
old one. Without it, everyone starts with an empty Goaal. Their goals are still stored, and come back once it is set.

`GOAAL_AUTH_URL` is the address where people sign in, for the `goaal` command. Without it, `goaal auth login` asks for a key.

Give all of these settings with every deploy: one without them makes the server refuse everyone. The goals stay.

`npx wrangler tail goaal-server` shows requests while they happen. Goals and tokens are not in it, but the addresses of
people are. Cloudflare keeps only the server's own lines: route, status and time.

## Tests

There are 84 server tests, for the parts that matter most. There are also 93 frontend tests.

```sh
npm run test:server     # from the Goaal folder
npm test                # the frontend, in a browser
npm run cloudflare:typecheck -w @goaal/server
```
