# Goaal: Rust migration plan

| | |
|---|---|
| Status | Built and tested on an Apple silicon Mac. Not released. Linux, Windows and Intel are not tested |
| Date | 27 December 2026 |
| Starting version | 1.5.0 (TypeScript, built with Bun) |
| Target version | 2.0.0 (Rust) |
| Board task | `gl_bqv203` |

> **Changed on 28 December 2026:** the TypeScript server stays, in `packages/server`, for local and hosted Goaal. Only the old TypeScript CLI is removed. The Rust program becomes the CLI for that server. Phase 9 below no longer applies as written. The Rust code for storage, tools, sharing and the local server is gone, with the scripts that compared it with TypeScript (`npm run record` and `npm run measure`). They are in git before 29 December 2026.

## 1. Summary

We will move the Goaal program from TypeScript on Bun to Rust. The main reason is size. The program file is 65 MB, and an empty Bun program is already 63 MB of that.

- The port covers about 8,700 lines: storage, MCP server, CLI, background app and sharing.
- The web app, the Cloudflare relay and the shared rules (about 1,900 lines) stay in TypeScript.
- The Rust program runs those same shared rules inside a small JavaScript engine, QuickJS. This keeps one copy of the merge rules.
- The database format does not change. People can go back to 1.5 at any time before phase 9.
- The Bun version keeps shipping until the Rust version passes every test.

## 2. Targets

CI checks the file size on every build from phase 1. Memory is checked at the end of each phase.

| Measure | 1.5.0 today | Target |
|---|---|---|
| Program file | 65.3 MB | 15 MB or less |
| One `goaal mcp` process, just started | 36 MB | 15 MB or less |
| The same after 1,000 calls, small workspace | 69 MB | 15 MB or less |
| The same after 100 calls, 20,000 tasks | 301 MB | 60 MB or less |
| Background app, small workspace | 29–31 MB | 40 MB or less, and level over 8 hours |
| Background app, 20,000 tasks, while all goals are read | 201 MB, then 79 MB | 40 MB or less |
| `goaal list`, small workspace | 78 ms | Not slower |
| `goaal list`, 20,000 tasks | 160 ms | Not slower |
| Goals, chats or files lost | – | None |

Measured on an Apple silicon Mac on 27 December 2026, with `npm run measure` and made-up data. Memory is the macOS "footprint" number. On Sam's own data, 1.4.0 used 31–71 MB for each MCP process, and 184 MB for the background app after 11 hours. The 8-hour run was not repeated with 1.5.0. The targets are design goals, not measured results.

## 3. Scope

**Moves to Rust**

| Part | TypeScript today | Lines, about |
|---|---|---|
| Storage | `models/` goal, file and database code | 1,900 |
| MCP server and tools | `tools/`, `mcp.ts`, task work and chat models | 2,100 |
| CLI | `packages/cli/bin`, `agent-connect.ts`, `settings.ts`, `listen-events.ts` | 1,200 |
| Background app | `app-server.ts`, `preview*.ts`, `pairing.ts`, `json-events.ts`, `routes/` | 1,600 |
| Sharing | `share-sync.ts`, `share-crypto.ts`, `relay.ts`, `chat-shared.ts` | 1,900 |

**Stays in TypeScript**

- `packages/app`: the web app
- `packages/website`: the website, www.goaal.app
- `packages/relay`: the Cloudflare relay
- `packages/server/src/shared`: the rules for merging, IDs, links, people, reviews and search

**Not part of this work:** new features, a new database format, a new share protocol, or changes to how the web app looks.

## 4. Rules for the port

1. **Same behaviour.** Tool names, inputs, results, commands, exit codes and local API answers stay the same. Any planned difference goes in the changelog.
2. **Same data.** `goaal.db` stays at schema version 1, and `workspace.json` at layout 3. (Later the server moved to
   `control.db` and shards, layout 4: see `packages/server/README.md`.)
3. **Same share protocol.** Rust and Bun copies must be able to share one goal.
4. **No live data in tests.** Tests use made-up data, or a copy in a temporary folder.
5. **Core changes go in both.** A core fix made during the port goes into both versions, with one test that runs on both.
6. **Finish each phase.** A phase ends only when its exit checks pass.

## 5. Design

```
goaal (one Rust program)
├── cli          commands and help
├── mcp          MCP server over stdin and stdout
├── server       web app files, local API, live events, pairing
├── sharing      encryption, sync, WebSockets, own relay
├── store        SQLite, locks, backups, old data
└── rules        QuickJS running packages/server/src/shared
        ▲
        └── the same source is used by the web app and the Cloudflare relay
```

The code goes in `packages/cli/`, with one crate for each part above and one small program crate.

### Main decisions

| Decision | Reason |
|---|---|
| Run the shared rules in QuickJS | Two copies of the merge rules could drift apart and damage shared goals. |
| Compile the rules at build time | Nothing is loaded from disk while Goaal runs. |
| Each `goaal mcp` opens the database itself, as today | It works without the background app, and there is less to change. |
| Build the web app into the program file and serve it from memory | No unpacked copy in the cache folder. |
| Take tool names, descriptions and input schemas from the TypeScript definitions in phase 4 | The text that agents read stays exactly the same. |
| Ship the Rust program in the npm package and the Claude Desktop bundle | Otherwise the TypeScript core must live on for them. |

### Libraries

Latest versions on 27 December 2026. Pin them in `Cargo.lock`. All of them build with Rust 1.91 or newer; the current stable version is 1.101.

| Need | Library | Version |
|---|---|---|
| MCP server | our own small JSON-RPC loop | – |
| Database, with SQLite built in | `rusqlite` | 0.44.0 |
| JavaScript engine | `rquickjs` | 0.15.0 |
| Commands | our own reader, from `commands.json` | – |
| Async work | `tokio`, on one thread | 1.55.0 |
| Local web server | `hyper` | 1.13.1 |
| Web requests | `reqwest`, with `rustls` | 0.13.5, 0.23.49 |
| WebSockets | `tokio-tungstenite` | 0.30.0 |
| Encryption | `aes-gcm`, `hkdf`, `sha2` | 0.11.1, 0.13.0, 0.11.3 |
| File watching | `notify` | 9.0.1 |
| Codex settings (TOML) | edited as text | – |

Two points to settle in phase 1:

- **MCP, commands and TOML:** the libraries first planned (`rmcp`, `clap`, `toml_edit`) could not give exactly today's answers, or added size for little use.
- **Windows:** the `rquickjs` docs call QuickJS support with the Microsoft compiler experimental. Run the rules tests on Windows from the first build. If they fail, use the GNU build for Windows.

## 6. Details that must match

These are easy to get wrong in Rust. Each needs its own test.

| Detail | What must happen |
|---|---|
| Field order | The web app compares goals as text. Keep the order of fields, and keep fields Goaal does not know. |
| Half an emoji | JavaScript text can hold one, but a Rust `String` cannot. Use our own JSON text type, and save such text in the `extra` column as today. |
| Text length | Limits count JavaScript characters (UTF-16), not bytes. |
| Numbers and dates | Write them as JavaScript does: `1`, not `1.0`, and dates with milliseconds and `Z`. |
| Locks | Use the same `<file>.lock` folders, with the same times. See the table below. |
| Database | WAL mode, full sync, foreign keys on, and a 10-second wait when busy. |
| Change signal | Update the file time of `workspace.json` with every save. |
| Safe writes | Write to a temporary file, sync it, then rename it. Data files are readable only by the user. |
| Backups | Keep 20 workspace backups and 7 daily database copies, as today. |
| Background app control | Keep `preview.json`, the token, and the status and stop requests, so each version can stop the other. |
| Web safety | Keep the host and origin checks, pairing tokens and security headers. |
| Missing in QuickJS | Supply random IDs, text encoding and base64 from Rust. |

**Lock times.** If one version thinks a lock is old too soon, it takes a lock that is still in use.

| Lock | Refresh | Old after | Where it is today |
|---|---|---|---|
| Goals and data files | 5 s | 10 s | `models/files.ts` |
| Pairing | 5 s (default) | 10 s (default) | `local/pairing.ts` |
| Starting the background app | 5 s (default) | 10 s (default) | `local/preview.ts` |
| Sharing | 10 s | 30 s | `local/share-sync.ts` |

Each also has its own number of retries. Copy those too.

## 7. Phases

Phases 1 to 3 can overlap. Phases 4 to 9 go in order.

### Phase 1: Set up the Rust project (`gl_bqv204`)

This is the start of the real program, not a test version. All of it is kept.

**Work**
- Install Rust, and add `packages/cli/` with formatting, lint and licence checks.
- Build for macOS and Linux (arm64 and x64) and Windows x64 in CI.
- Link every library in section 5, and build in the web app, so the size is real from day one.
- Compile the shared rules and run them in QuickJS.
- Add the file size check to CI.

**Exit checks**
- The program builds and starts on macOS, Linux and Windows.
- The shared rules give the same answers in QuickJS as in Node, on all three.
- The file is 15 MB or less.

If the file is too big, fix that here. Remove unused library features first, then replace the largest library.

**Found in phase 1** (Apple silicon Mac, 27 December 2026)

- **Size:** 7.0 MB for Apple silicon, 7.7 MB for Intel. Every library and the web app are in it, but most of Goaal's own code is still to come.
- **Memory:** 4.3 MB at most in `goaal self-check`, which uses every part once. This is with test data only.
- **Rules:** QuickJS gave the same answer as Node to all 2,944 questions, including upper and lower case for all of Unicode.
- **MCP versions:** the Rust server accepts the same protocol versions as today's server.
- **TLS:** `rustls` marks its smaller `ring` option as deprecated, so we use `aws-lc-rs`. It adds 0.5 MB.
- **Linux and Windows:** not run yet. They run in CI after the first push.
- **For phase 8:** choose the oldest Linux to support, because a program built on a new Linux may not start on an old one. Include the licence texts of the libraries.

### Phase 2: Record how Goaal works today (`gl_bqv205`)

**Work**
- Save the inputs and results of all 52 MCP tools, every CLI command, and every local API route.
- Make test data folders: empty, normal, very large, odd text, shared goals, and each older layout.
- Measure size, memory and start time of 1.5.0.

**Exit checks**
- The Bun version gives the same recorded results twice in a row. Times and random IDs are replaced first.
- The new 1.5.0 numbers are in section 2.

**How to use it**
- `npm run record -- <program> --check` compares a program with the recordings. It takes about 15 seconds. Without `--check` it records again.
- `--only chat-tools` runs one part. `--full` keeps long answers whole, to see what differs.
- It stops when a tool, a command or an API address has no recording.
- The recordings are in `recordings/`. The saved data folders in `recordings/data` were made with the real 1.0, 1.2, 1.4 and 1.5. The very large workspace is made by `scripts/record/large.ts`. Shared goals are made live, with the program's own relay.

**Found in phase 2** (Apple silicon Mac, 27 December 2026)

- **Recorded:** 52 tools, 84 commands and 18 API addresses, in 1,168 steps. Several runs in a row gave the same results.
- **Bun and Node agree,** apart from the `content-length` header (not recorded), the text of two errors that come from Bun or Node (a file that is not UTF-8, and `chat list` with a broken `workspace.json`), and `install`, because the source starts through Node. The Rust version may word those two errors in its own way.
- **Three bugs in 1.5.0 that the Rust version must not copy.** They are fixed in `dev` (`638f0ff`), and are not in the recordings:
  1. *Goals can't be opened after a text file with a byte order mark is attached.* Only the Bun program. Bun's SQLite drops the mark, so the saved size is wrong and the whole workspace counts as invalid.
  2. *Long output to a pipe is cut off, without an error.* Only the Bun program. `goaal export | gzip` can make a broken backup. `goaal export > file` is complete.
  3. *`goaal share remove <memberId>` fails for a member ID that starts with a dash,* about 1 in 64. `goaal share remove -- <memberId>` works.
- **Memory grows with the workspace,** because every call reads all goals. The Rust version should read only what a call needs.
- **Not recorded:** Linux and Windows, the 8-hour run, `goaal events` without `--once`, and answers from the real relay. `install` has Mac paths, so it needs its own recording on other systems.

### Phase 3: Make the tests run on any version (`gl_bqv206`)

Today, 33 of the 35 core test files import the TypeScript code. The browser tests use Vite's server, not Goaal's.

**Work**
- Add a setting that names the `goaal` program to test.
- Change the core tests to use the CLI, MCP server or local API. Tests of the shared rules can stay as they are.
- Open the web app from the `goaal` program in the browser tests.

**Exit checks**
- All tests pass on the Bun program on macOS, Linux and Windows.
- No test was removed without a replacement.

**How to use it**
- `npm run test:server` and `npm test` run the source. `GOAAL_TEST_PROGRAM=release/goaal-darwin-arm64` in front runs them on that file instead.
- `packages/server/tests/program.ts` starts `goaal` with its own home folder and data. It uses the CLI, the MCP server and the local API, and looks into the saved database. To let time pass, it makes the saved times older.
- `packages/app/tests/e2e/program.ts` does the same for the browser tests. The pages that only goaal.app has (`seo.spec.ts`) still run on Vite, because the program does not serve them.

**What still runs only on the source**
- `packages/server/tests/source/`: parts that can't be reached from outside. These are the table code, API route list, share code parts, chat trimming, pairing code expiry, connect details, preview failures, the default relay, and a save made from an older read. The phase that ports each part must add a Rust unit test for it.
- Tests of the shared rules (`merge`, `task-notes`, `follow-up-rule`). The rules stay in TypeScript, and `scripts/rules/parity.ts` compares both engines.

**Found in phase 3** (Apple silicon Mac, 27 December 2026)
- *The Bun program gave a raw error when the relay is down,* where the source says "The relay cannot be reached". Fixed. The Rust version must give the plain message too.
- *The recorder could report a difference that was not there,* when a random ID held the digits of a port. Fixed.
- **Not run:** Linux and Windows, so the first exit check is still open.

### Phase 4: Port storage and the MCP server (`gl_bqv207`)

**Work, in this order**
1. Save goals exactly as Bun does (`gl_bqv212`).
2. Let Bun and Rust share one data folder (`gl_bqv213`).
3. Move data from 1.4 or older (`gl_bqv214`).
4. Port the 52 MCP tools (`gl_bqv215`).

**Exit checks**
- Data saved by Rust and read by Bun is the same text, and the other way round.
- Both versions write at once for 10 minutes. One is killed part-way. No saved change is lost.
- Moving old data gives the same result as Bun, also after a stop half-way.
- All MCP tests pass, within the memory target.

**Result** (27 December 2026, Apple silicon Mac)
- All 1,168 recorded steps pass. Four answers differ on purpose: see `scripts/record/intended.ts`.
- `compare-store`, `compare-chats`, `compare-move` and `compare-mcp` give the same random work to both versions. They find no difference that was not meant.
- `goaal mcp`: 2.3 MB at the start, 6.5 MB after 1,000 calls, 47 MB with 20,000 tasks.
- With 20,000 tasks, `search_tasks` is slower than in TypeScript (177 against 122 ms). Everything else is as fast or faster.

### Phase 5: Port the CLI commands (`gl_bqv208`)

**Work**
- Port goals, tasks, work, chats, files, settings, `events`, `connect`, `disconnect` and `uninstall`.
- Keep the help text, the JSON output, and the split between normal output and errors.

**Exit checks**
- Recorded output and exit codes match.
- `connect` keeps other settings in the Claude, Cursor and Codex files.

**Result**
- Help, output, errors and exit codes match for all 84 commands, and for 3,302 command lines that are right or wrong.
- `goaal list` takes 14 ms, and 140 ms with 20,000 tasks.

### Phase 6: Port the background app (`gl_bqv209`)

**Work**
- Port the web server, local API, live events and pairing.
- Port `start`, `stop`, `status`, `pair` and `unpair`.
- Replace the Node message channel used at startup with one that works on all systems.

**Exit checks**
- All browser tests pass, except sharing.
- The Rust version can stop and replace a running 1.4 or 1.5 app on the same port.
- Requests with a wrong host, origin or token are refused.
- Memory stays level for 8 hours with real data.

**Result**
- All 92 browser tests and 244 server tests pass on the Rust program.
- Of 1,125 raw requests, 1,064 get the same answer. The other 61 are named in `scripts/compare-server.ts`.
- 5.4 MB with a small workspace, 22 MB with 20,000 tasks.
- **Still open:** the 8-hour run.

### Phase 7: Port sharing and sync (`gl_bqv210`)

This has the highest risk, because a mistake can reach other people's goals.

**Work**
- Port encryption and share codes first, and test them against saved Bun examples.
- Port sync, shared chats, WebSockets and reconnecting.
- Port the `share` commands. `goaal relay` was ported too, and then removed (27 December 2026): Sam wants one relay to maintain, the TypeScript one in `packages/relay`.

**Exit checks**
- Each version can read what the other encrypted.
- A Rust and a Bun copy edit one goal at once, and also after one was offline. Both end with the same goal.
- All sharing tests pass with the relay in `packages/relay`. `scripts/with-relay.ts` starts it for them.
- A security review of encryption, pairing and the local API has no open serious finding.

**Result**
- `compare-sharing` ends with the same goal and the same chats in every mix of versions, also through the Cloudflare relay code on this computer.
- *Found and fixed:* the background app ended without waiting for a running sync. Its lock then stopped the next `goaal share` for up to 30 seconds.
- **Not run:** the real relay over the internet.

### Phase 8: Release the Rust version (`gl_bqv211`)

**Work**
- Build and sign all five programs. Keep the current file names, so the installers still work.
- Change the npm package to one small launcher and one package per system. `goaal connect` must save the path of the Rust program, not the launcher, so that Node does not stay in memory.
- Change the Claude Desktop bundle to use the Rust program.
- Make the version check understand beta numbers. Today it ignores them.
- Update the README, docs and licence notices.

**Release steps**
1. Beta on our own computers for one week, after a full backup.
2. Public beta as a GitHub pre-release and the npm `beta` tag, for two weeks.
3. Release 2.0.0.

**Exit checks**
- Updates from 1.4 and 1.5 keep every goal, chat and file on every system.
- An update works while old agent sessions are still running.
- Going back to the last Bun version works, with the newest data.
- No open data loss or security bug.

**Result so far**
- The version is `2.0.0`. The npm packages, the Claude Desktop bundle and the release workflow are ready. Nothing is published, and the workflow has never run on GitHub.
- An update from 1.5.0 with an open agent session works: both saved 40 tasks at once, and none was lost. Going back to 1.5.0 keeps them.
- On 27 December 2026 the owner chose to release 2.0.0 without the two beta periods, after installing it on their own Mac with their real goals. The checks on every system still come first.
- **Shared goals through the real relay work:** seven goals synced without an error.

### Phase 9: Remove the old TypeScript core (`gl_bqv216`)

Start this one month after 2.0.0, if no serious bug is open.

**Work**
- Point Vite's development server at the Rust program.
- Move the tool definitions into the Rust project.
- Remove the old core, the Bun build and the parts of the tests that only served them.

**Exit checks**
- A new checkout builds and passes all tests without Bun.
- Only the shared rules are left in `packages/server`.

## 8. Risks

| Risk | Chance | Harm | What we do |
|---|---|---|---|
| Goals change or are lost when saving | Medium | High | Exact text tests, daily backups, and phase 4 before anything else |
| Old and new versions write at once | High | High | Same locks and database settings, plus the 10-minute test |
| Sync damages a shared goal | Low | High | One copy of the merge rules, and tests with both versions |
| QuickJS has problems on Windows | Medium | Medium | Test on Windows from phase 1, with the GNU build as the second choice |
| The program is over 15 MB | Low | Medium | Link everything in phase 1, and check size on every build |
| TypeScript and Rust versions drift apart | High | Medium | Only fixes in the core during the port, each with a shared test |
| An MCP app does not accept the new server | Low | High | Test Claude Code, Claude Desktop, Cursor and Codex in the beta |
| Antivirus tools flag the new Windows file | Medium | Low | Sign it, and test before release |

## 9. Going back

- **Before release:** nothing to undo. Users still have the Bun version.
- **During the beta and until phase 9:** install the last 1.5 version again. The data format is the same, so it opens the newest goals.
- **If data is damaged:** stop Goaal, keep a copy of the data folder, then restore from `backups/`.

Stop the release at once if a goal is lost, a shared goal is damaged, or a security check fails.

## 10. When it is done

- 2.0.0 is out on every system, through the installers, npm and the Claude Desktop bundle.
- The size and memory targets in section 2 are met, with measured numbers.
- All tests pass on the Rust program.
- The old core and the Bun build are gone.

## 11. Before we start

1. Publish 1.5.0 (`gl_bqv179`), so the starting point is fixed.
2. Agree to install Rust on the development computer.
3. Allow only fixes in the core until 2.0.0. New web app features can go on.

## Sources

Library versions come from [crates.io](https://crates.io). The Rust version comes from the [Rust release channel](https://static.rust-lang.org/dist/channel-rust-stable.toml). See also [rquickjs and its supported systems](https://docs.rs/crate/rquickjs/latest), [serde_json and half an emoji](https://github.com/serde-rs/json/issues/827), and [publishing programs on npm](https://blog.sentry.io/publishing-binaries-on-npm/).
