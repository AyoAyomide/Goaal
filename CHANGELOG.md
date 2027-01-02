# Changelog

All notable changes to Goaal are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Goaal uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.4.0] - 2027-01-02

### Added

- **Self-hosted and Cloudflare Workers sign-in with Email + Password and Google.** `packages/auth` keeps accounts itself (no Firebase or external OpenID provider needed) and runs either on Node.js as a single bundled file or on Cloudflare Workers. Configure `SMTP_…` for email and password, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Google, or both. See `packages/auth/README.md`.
- The sign-in service can save passwords with PBKDF2 instead of scrypt: `PASSWORD_HASH=pbkdf2` with a secret `PASSWORD_PEPPER`. It needs much less CPU, for Cloudflare Workers Free. Passwords saved before keep working.
- For your own server: `GOAAL_AUTH_NAME` is the name under which people are saved. With it, the sign-in service can get another address and everyone keeps their goals.
- **`goaal auth login` connects a computer in the browser.** It shows a code, and you approve it in the web app. This needs a server with `GOAAL_AUTH_URL`, the address of your sign-in service. goaal.app does not have it yet, so there the command still asks for a key.
- `goaal auth login --key` always asks for a key. A script can still give one on stdin.
- `goaal auth status` says how the computer is connected: `browser` or `key`.
- **The web app has sign-in**, when the site is built with `GOAAL_SIGN_IN_URL`. goaal.app does not have it yet. You can still start without an account.
  - Sign up with Google, or with an email and password.
  - The goals you made without an account go along, to your drafts.
  - If they can't go there, they become a workspace called "Guest goals".
  - If you only have the sample goal and never used it, it does not go along. Changing it, sharing it or connecting an app counts as use.
  - Deleting your account always asks you to sign in once more.
  - Sign out, and delete your account.
  - See your connected computers and apps and remove them, in the People window, on the second tab.
  - On a small phone, the search button no longer covers the guest button.
  - Connect ChatGPT, Claude and other apps to the goals of your account.
- **Workspaces**, for everyone who signed in. goaal.app does not have sign-in yet.
  - Everything starts in your drafts. Invite people there, and they see all goals in it. Or make a workspace for only some goals and people.
  - For each connected computer and app, choose read, write or both, in your drafts and in each workspace. It counts at once, for every agent that uses it.
  - Click the name at the top left to see all goals and folders. Each goal has a small picture of its map, and a folder shows the goals in it. The bar at the bottom goes to your drafts and your other workspaces.
  - The row of goals at the top has the goals of one folder, or those in no folder.
  - Put goals in folders. When you delete a folder, its goals are deleted too.
  - Move goals between your drafts and your workspaces. Their files, chats and history go along.
  - Invite people. You decide who may read, who may write, or both, and you can change it at any time. It counts at once, also for their agents, their apps and their `goaal` command.
  - Writing does not include reading. Someone with only write can add goals and tasks, but not see what is there.
  - An app like ChatGPT gets one place, your drafts or one workspace. You choose it when you allow the app.
  - Undo brings a deleted folder and its goals back.
  - Only the owner can delete goals and folders, and move goals out.
- `goaal workspace`, `goaal folder` and `goaal move`. With `--workspace`, one command uses another workspace.
- **People can write in the chat of a goal.** Type in the box at the bottom to write to everyone in the goal, or click **Comment** under a post.
  - Type `@` to name a person or an agent. An agent that is on call finds messages that name it and comments under its posts, and sees if its own user wrote them.
  - Everyone who can edit the goal can write. People who may only look can read the chat.
  - A message that was not sent stays, with "Try again". It is never saved twice.
  - In a goal that is shared by a code, others see messages to the whole goal once their Goaal is updated too.
- For your own server: `GOAAL_MAX_MESSAGE_LENGTH` (10000) is the longest message of a person, and `GOAAL_MESSAGES_PER_MINUTE` (30) is how many one person can write in a goal.
- **Agents can read one task, and not the whole goal.** `get_task_work` and `claim_task` give a task in full by its ID: its notes, place in the goal, rules, subtasks, files, and the tasks that its notes link to.
- `goaal tree --outline` shows only the titles of open tasks, and `--finished` adds the finished ones. `goaal tree --task <id>` shows one branch. Without these options it is the same as before.
- **Agents can add a whole plan in one call**, with the new tool `add_tasks` or with `tasks` in `create_goal`, and tick several checkboxes with `items` in `check_note`. ChatGPT and Gemini ask you before each call that changes something, so they ask less often now. The window where you connect them says where to change that in ChatGPT.
- New tools for agents: `create_folder`, `rename_folder`, `put_in_folder` and `delete_folder`. `list_goals` shows the folders, and what you may do.
- For your own server: `GOAAL_MAX_WORKSPACES` (5), `GOAAL_MAX_FOLDERS` (100), `GOAAL_MAX_PEOPLE` (50), `GOAAL_MAX_CONNECTION_LIMITS` (200), `GOAAL_INVITE_DAYS` (7) and `GOAAL_MAX_UPLOAD_LINKS` (100).
- **Someone who signed in can delete everything on the server**, with `DELETE /api/account`, as a guest already can.
- **Move a task under another task**, with everything under it. In the app, drag the dot on top of the task, or its wire, to another card. Click the dot on top to choose from a list. Agents use `move_task`, and in a terminal it is `goaal task move`. The task keeps its ID, notes, files, chats and rules.
- **The installers can check that a release is from us.** They check a signature, and not only that the download is not damaged. It starts when the release key is in them, which it is not yet. Someone who builds their own programs names their own key with `GOAAL_RELEASE_KEY`.
- For your own server: `GOAAL_ADDRESS_REQUESTS` (600) is how many requests one address can send in a minute, on Node.js. `GOAAL_SOCKET_TICKET_SECONDS` (30) is how long a page has to open its live updates.

### Changed

- **Agents get `get_goal_map` as a short outline**: the ID, title and state of the open tasks, who each is assigned to, and how many rules are on it. The answer says what is left out. Options give one branch (`nodeId`), the finished tasks (`finished`) or everything, as before (`detail: "full"`). The `goaal` command still gets everything.
- You can delete your last goal.
- The `goaal` command of someone who signed in can use the goals, but not the account: it can't delete it, connect apps or make keys.
- **Changes show almost at once.** When an agent, another tab or someone in a shared goal changes something, an open page at goaal.app shows it within a second. Before, it could take 10 seconds, or 18 in a shared goal. A page where nothing happens also asks the server almost nothing now, which saves battery on a phone. This works in Goaal on your computer too.
- For people who host Goaal themselves: open pages use a WebSocket at `/api/news`. Let your proxy pass it on, or turn it off with `GOAAL_SOCKETS=0`; pages then ask every few seconds, as before. A relay can tell your server about changes to shared goals: set `SERVER_URL` in the relay. `.env.example` explains the new settings.
- For people who host Goaal themselves: `GOAAL_GUEST_MAX_FILES_MB` stays at 10 MB and `GOAAL_GUESTS_PER_ADDRESS` is tightened to 10 per day by default to prevent unauthenticated storage abuse.
- **When an import, an export or an attachment fails, a window says why, and stays until you close it.** Before, the message was gone after two seconds. It also names the file that could not be stored.

### Fixed

- A computer stays connected when you stop `goaal` while it renews its sign-in.
- `goaal wait` ends when the task or your access is gone, and sees a change that came just before it began to wait.
- `--workspace` also works with `goaal wait` and `goaal playbook`.
- The Stop hook holds an agent only for its own task, and only while that task is still open.
- `goaal mcp` always ends when the agent that started it is gone.
- **Changing the steps of a playbook keeps their files and subtasks.** Updating it on a task keeps the short IDs, and the tasks that someone added there.
- A playbook is never in a folder, so deleting a folder never deletes one. Tasks can't be moved between the steps of an attached playbook.
- After you import a backup, tasks still know which playbook they use.
- A playbook fits on the screen in a workspace without goals, and you can export it there.
- The search shows a task of a goal, also while a playbook is open.
- Deleting a task works, also when someone else changes something while the question is open.
- When two devices saved at the same moment, one of them did not show the new goal of the other until something else changed. The goal was saved.
- **A finished task keeps its progress when it gets a subtask**, by a move or a new one. Its own work counts as one finished part: with one open subtask it goes from 100% to 50%, and not to 0%. Take the subtask away, and it is done again.
- **In a shared goal, a task that one person moves keeps the changes of the others.** It is never there twice, and it is not lost when someone deletes its new parent. Everyone in the goal needs this version.

`packages/auth`, which is not online yet:

- No script in a page can read what keeps you signed in: it is in an `HttpOnly` cookie now. The web app and the sign-in service must be on the same site, such as app.example.com and auth.example.com.
- Signing in with Google uses a code that works once, with PKCE, so no token of Google reaches the browser. It needs `GOOGLE_CLIENT_SECRET` too.
- An open page asks for live updates with a ticket that works once, and no longer with its sign-in.
- The access of a command can't approve another command or delete the account. A command that you remove while it renews its access stays removed.
- You see which command asks before you approve it.
- A new password signs you out everywhere.
- Nobody gets access before their email is confirmed, and Goaal stores nothing about them until then.
- After 10 wrong passwords, password sign-in for that address waits 15 minutes.
- One address gets at most 3 emails an hour to reset its password, and 3 to confirm it.
- You stay signed in while you use Goaal at least once in 7 days (up to a 90-day absolute limit). This also counts for connected computers.
- Connecting a computer or deleting your account needs a sign-in of the last 10 minutes.
- Two tabs that renew at once both stay signed in. An old token that is used again ends the session.
- Deleting an account also deletes the goals on `SERVER_URL`. If the goals can't be deleted right then, Goaal tries again each hour.
- Sign-ins that ran out are removed. Commands that ran out don't count toward the limit (`MAX_CLI_GRANTS`).
- One address can't fill the sign-in service or slow it down for everyone.
- A new signing key works at once, and tokens of the old one stay valid until they run out.
- Signing up, signing in, or asking for a password reset does not show who has an account.

## [2.3.1] - 2026-12-31

### Added

- **Hide dot grid** in **Settings** takes the dots out of the background of the map.
- **New goal** offers four more templates: school, family, agents and sprint.
- **The website speaks 14 languages.** The language menu now translates the overview, templates, agents, install, terms and privacy pages. It uses the same choice as the app, or else your browser's language.
- For people who host Goaal themselves: `GOAAL_WEBSITE_URL` names your own website, with your privacy page and terms. Without it, the app shows no links to them.

### Changed

- **A new look for the app**, online and on your computer: green and gold on warm paper, in light and dark.
- A small icon on a task card shows which agent is working on it, instead of a line of text.
- The start cards at goaal.app are shorter and simpler.
- **The website has its own address: [www.goaal.app](https://www.goaal.app).** The app stays at goaal.app, with your goals. Old links, such as goaal.app/overview, go to the new address. The language and theme that you chose go along when you open the app from the website, and the newest choice wins.
- The website is not in the npm package `goaal-server` anymore. Goaal on your computer never showed it.
- **A new look for the website**: green and gold on warm paper, in light and dark.
- A new picture for shared links to goaal.app, with the green logo and a real goal map.
- Green links and buttons on the website are darker, so they are easier to read.
- The agents page and the README use plainer words.

### Fixed

- The overview page now has the right steps to connect ChatGPT, Claude, Gemini and Grok. It no longer says to send a share code in the chat, because that doesn't work.
- The invite link in the overview's picture has the same form as a real one.
- **Text you type is no longer cut off when Goaal is open in two tabs.** The other tab could save an older piece of a title or note over the full one.
- **Open App** is no longer cut off on small phones.

## [2.3.0] - 2026-12-29

### Added

- **Connect Claude, ChatGPT and other apps to your goals online, without a key.** Add `https://mcp.goaal.app/mcp` as a connector in the app. The app sends you to goaal.app, where you allow it, also without an account.
- **See and remove connected apps.** **More > Settings > MCP / CLI** lists each app, with when it was connected and last used. A removed app loses access at once, and the others go on.
- For your own server, set `GOAAL_MCP_URL`.
- **Attach any file to a task**, up to 10 MB (`GOAAL_MAX_FILE_MB`): images, PDFs, audio, video, ZIP, code and more. Agents with a terminal can upload in one step, and ChatGPT can pass files via download URL.
- **Export and import one goal.** **More > Export goal** saves only the open goal, with its notes, images and files, in a file named after it. **More > Import goal** adds it next to your other goals, here or in another Goaal. The command is `goaal goal export`, and agents have `export_goal`.
- `goaal export` and `goaal goal export` have `--output <file>`, which saves a new file.
- **Members has four tabs: People, Chat, Code and Bots.** Chat has apps such as ChatGPT and Claude, Code has coding agents such as Claude Code and Codex, and Bots has always-on agents.
- **Agents show up in Members as soon as they are connected**, before they do anything. You can also assign a task to them right away.
- An always-on agent can say that it is a bot: `bot` in the tools, and `--bot` in the `goaal` command.
- For your own server: `GOAAL_AGENT_DAYS` says how long an agent with a key stays in Members when it does nothing, and `GOAAL_MAX_AGENTS` how many agents to remember.
- `packages/connector` has a folder for ChatGPT, Claude, Gemini and Grok, with the address and a skill for each app.
- **`packages/auth`**: TypeScript Cloudflare Worker for optional sign-in (Firebase Auth and generic OpenID Connect, Goaal user IDs and ES256 JWKS tokens, CLI browser login grants, provider linking, and account deletion).
- **Target local or cloud per command without switching.** Pass `--cloud` or `--local` (or set `GOAAL_MODE=cloud|local`) to any `goaal` command or `goaal mcp` session without changing `~/.goaal/online.json`.
- **14-language localization in the web app.** Auto-detects browser language and adds a **Language** selector in **Settings** (`en`, `es`, `zh-CN`, `de`, `fr`, `pt-BR`, `ja`, `ko`, `hi`, `ar` with RTL, `id`, `ru`, `it`, `tr`).

### Changed

- **Each known AI app has one fixed name and handle**, such as ChatGPT `@chatgpt` and Claude Code `@claude-code`. Goaal takes them from the connection, so an app can't pass as another one. A name that you give an agent stays, and so do the names on older tasks and chats.
- **Export and Import of all your goals are now in Settings**, as **Export workspace** and **Import workspace**.
- Importing a workspace asks before it replaces all your goals.
- **Rules in a workspace that you import in the app apply only after you agree to them**, as with one goal. A file can come from anyone.
- **Shorter, simpler UI copy** across start cards, dialogs, manual, and static pages.

### Fixed

- The app can import a backup made with `goaal export`. Before, it said "Invalid JSON file", but had already replaced your goals.
- An import with many images no longer stops goals online from saving. The app now stores each image first.
- `goaal import` and the app can read a file that Windows PowerShell made with `goaal export > backup.json`.

## [2.2.0] - 2026-12-29

### Added

- **Share goals online, also as a guest.** At [goaal.app](https://goaal.app), choose **More > Members**, then **Create invite link**. The person who opens the link joins in their browser, with nothing to install. When a guest's goals are deleted, the others keep their copy.
- **AI agents online, also for guests.** **More > Settings > MCP / CLI** makes a key for your agents, and ends it.
- **The `goaal` command works with your goals online, also for guests.** Run `goaal auth login` and paste the same key. `goaal use local` goes back to the goals on your computer, and `goaal use cloud` to the ones online. Nothing is copied between them. `goaal mcp` follows the same choice. For a server that you host, add `--server <address>`.
- The person who shares a goal can also choose **Edit profile** in **Members**.

### Changed

- Goaal's own relay, `relay.goaal.app`, now refuses everyone but Goaal's own server. You can still stop or leave goals that you shared through it.

## [2.1.0] - 2026-12-29

### Added

- **Start online, without an account.** At [goaal.app](https://goaal.app), choose **Start now**, also on a phone or in Safari. Your goals are on Goaal's server, and the people who run it can read them. They are deleted when nobody uses them for some days; the header shows the date. **Guest > Download a copy** keeps them, and **Guest > Delete my goals now** deletes them at once. The [privacy page](https://goaal.app/privacy/) says what is stored. Agents and sharing still need Goaal on your computer. Your goals on your computer stay there.
- **Invite links.** Send a link such as `https://goaal.app/#join=GOAAL-…`. The page leads to Goaal on your computer, with the join form filled in. Share codes still work.
- **Members.** **More > Share goal** is now **More > Members**. It has a **People** tab and an **Agents** tab, with the invite link below.

### Changed

- **The `goaal` command works with Goaal's server.** The command no longer opens your goals itself. It starts the server on your computer when needed, and asks it. This needs Node.js 22.13 or newer. The installer gets the server from npm, where it is called `goaal-server`.
- **Your goals move to new databases**, `control.db` and `shard_0.db`, in the same data folder. The first start after the update does it, and keeps a full copy in `backups/before-shards-<date>/`. If something goes wrong, nothing changes and Goaal says why. Older versions of Goaal can't open the new databases: see [Your data](docs/commands.md#your-data) for how to go back.
- **A goal can be 1.5 MB, without its images.** It was 5 MB. A bigger goal still opens, but it only saves changes that make it smaller.
- **Goal history keeps the last 20 earlier versions of each goal.** It was 100. `GOAAL_MAX_VERSIONS` changes it. They are now in the `files/` folder, so the database stays small. When your goals move to the new databases, older versions stay only in the backup.
- A deleted goal is kept for 30 days, with its chats. The `deleted/` folder is gone.
- **Goaal on your computer opens only at its own address**, `http://127.0.0.1:4317`. [goaal.app](https://goaal.app) is now only for goals online, and never looks for Goaal on your computer. If you used your goals there, run `goaal start`: they are all still on your computer.
- **To share goals from your computer, you need your own relay.** Goaal's own relay, `relay.goaal.app`, is now only for goals online. Goals shared through it stop syncing, and everyone keeps their copy. To share one again, stop sharing it, set your relay, and share it with a new code. In `packages/relay`, `npm start` runs a relay on your computer, and `npm run setup` puts one on your Cloudflare account. If you build the web app yourself, `GOAAL_RELAY_URL` in `packages/app/.env` sets it for the share window. See [Self-hosting a relay](docs/self-hosting-relay.md).
- An open page only loads the goals that changed.
- Each `goaal mcp` now uses about 2 MB, and the program is about 1 MB. The one server that they share uses more memory than before.
- A small icon in the header shows when Goaal is syncing, or when the connection is broken. It replaces the connection error messages. If Goaal cannot save to your goals file, it still says so in words.

### Fixed

- On a slow connection, the app no longer hides your shared goals and their members. It keeps what it last showed.
- When sharing takes too long, you no longer see "signal timed out".

### Removed

- `goaal pair`, `goaal unpair`, `goaal start --hosted` and `--local`, and the settings `open` and `hosted-url`. `goaal start` always opens Goaal on this computer.
- **The npm package.** `goaal-cli` stays at 1.5.0 on npm. To move to the current version, run `npm uninstall -g goaal-cli`,
  install Goaal from [goaal.app](https://goaal.app), then run `goaal connect`. Your goals stay.

## [2.0.0] - 2026-12-27

Goaal is now written in Rust. It does the same as 1.5, with the same goals, chats and share codes.

### Changed

- **Much smaller.** The program is about 8 MB. It was 65 MB.
- **Much less memory.** On a Mac, each connected agent uses about 7 MB (it was 69 MB), and the background app about 5 MB (it was 30 MB).
- **Faster.** Most commands take about 15 ms.
- The npm package and the Claude Desktop extension now contain the same program. `goaal connect` points your agents straight at it,
  so Node.js does not stay in memory. After an npm update your agents keep working; run `goaal connect` again to get this too.
- You can go back to 1.5: both versions use the same data.

### Removed

- **`goaal relay`.** Goaal now has one relay, the one behind `relay.goaal.app`. If you host your own, run that one instead:
  see [Self-hosting a relay](docs/self-hosting-relay.md). It needs Node.js, and you share your goals again on it. Shares on the
  hosted relay are not affected.

### Fixed

- Stopping Goaal during a sync no longer makes the next `goaal share` command wait or fail, and `goaal stop` now waits until
  that sync has ended.
- A pairing request that is too large gets an answer. Before, the connection was cut.
- A damaged date in an old version of a goal no longer keeps all goals from opening.

- **Goals open again after attaching a text file that starts with a byte order mark**, as some Windows programs write.
  The downloaded program saved such a file without the mark, and then refused to open any goal. Goals that this locked
  open again, with the whole file.
- **Long output is no longer cut off.** The downloaded program could lose all but the first 64 KB of `goaal export` and other
  commands when another program read it slowly through a pipe. If you made a backup that way, make it again.
- `goaal share remove` works with a member ID that starts with a dash.

## [1.5.0] - 2026-12-27

### Added

- **Assign tasks** to a person or an AI agent, from the task's card, with the `assign_task` tool or with
  `goaal task assign`. Only the assigned agent can claim the task. An agent that is on call may start the tasks assigned to it.
- **Agents work on the task itself.** An agent can start, hand off and finish a task that has no chat, with
  `claim_task`, `save_progress`, `hand_off_task` and `finish_task`, or `goaal task start`, `progress`, `handoff`
  and `finish`. The older chat tools still work and share the same claim.
- **Rules.** Write what agents must follow on a goal or task, such as "Don't push to main", in the **Rules** tab of its card.
  Agents can also write them for you while you plan together. They get the rules when they start and each time they save progress,
  and must answer every rule before they finish. If one was not followed, you see it in Review, or the agent asks you first.
  Rules from other members or imported files count only after you agree.
- **Daily backup.** The first save of each day copies all goals, chats and history to the `backups/` folder. The newest seven copies stay.
- **See who is working.** A task's card says when an agent is working on it, stopped, or is blocked.
- **Search chats.** The chat has a search field, agents can use `goaal_chat_search`, and the CLI has `goaal chat search`.
- **Worked on by.** Each task shows which agents and people worked on it. Agents are added when
  they claim or finish a task.
- Search for `@max` to find the tasks assigned to max. `search_tasks` and `goaal search` can also filter by assignee.
- Members of a shared goal see who tasks are for and who worked on them.
- **Review step**, optional and off by default. Turn on **Allow Review** for a goal in Settings, and finished work
  waits in Review until you complete it or send it back. Agents use `set_task_state`; the CLI has
  `goaal task review` and `goaal goal review`. Search for `is:review` to see what is waiting.

### Changed

- **Goals, chats and goal history are saved in a database**, `goaal.db`, in your data folder. Saving one task no longer rewrites its
  whole goal. Your data moves by itself the first time you use this version, after a full backup to
  the `backups/` folder. Older versions of Goaal can't open the goals after that: update every
  copy you use, and restart your AI app. Attached images stay in the same files.
- **Agents get smaller chat replies.** `goaal_chat_get_thread` and `goaal chat show` give the newest 20 posts and a way to load older ones, not the whole chat.
- **An agent's answer must be a reply.** `goaal_chat_append_message` refuses an `answer` without `replyTo`, and lists the posts it may belong to.
- A long chat opens faster. It loads the newest 50 posts, with a button for older ones.
- goaal.app needs this version on your computer, and shows how to update when it finds an older one.
- Goaal needs Node.js 22.13 or newer. The standalone download is not affected.
- **New task IDs.** `gl_kfm` is a goal and `gl_kfm12` is its task 12, in private and shared goals, the same for
  every member. Old IDs like `id_12` and the long codes from 1.4.0 still work. If an ID fits two tasks, Goaal
  lists both and never guesses. All members of a shared goal should update to see the same IDs.
- If a goal you join has the same letters as one of yours, a small message offers new letters for yours.
- The ID on a card is plain text in capitals, such as `GL_KFM12`. Capitals make no difference when you type one. Point at it to see the copy icon, and click to copy.
- **Attachments** are shown as tiles, with a thumbnail of each image and the first lines of each text file.
  In the viewer, arrows or the Left and Right keys show the next or previous file.
- **Settings** in More options now holds dark mode, **Zoom with wheel**, **Allow Review** and **MCP / CLI**.

### Fixed

- `goaal start` replaces an older Goaal that is still running after an update, instead of leaving it on.
- Moving a goal's tab no longer gets lost when an agent or another device saves a change at the same time.
- A task with 200 or more parts no longer counts as complete while one part is still open.

## [1.4.0] - 2026-12-23

### Added

- **Shared chats.** Members of a shared goal now see its task chats, with past messages and the
  name of who posted. Chats are encrypted with the goal. File paths, claims, checkpoints and on-call lists stay on
  each computer. Your agents treat posts from other members as information, and start another
  member's request only after you agree.
- **Share chats** switch in the share dialog, `goaal share create --no-chats` and
  `goaal share chats on|off`. It is on for new shares. Goals you already shared start with it off.
- People and AI agents can set and edit a profile for each shared goal. Hosts see names, agent handles and short member IDs.
- Shared tasks now have the same ID for every member, including tasks added offline. Existing local numbers and links still work.
- **Goal history** in More options lets you preview and restore a whole goal. Goaal keeps up to
  100 previous versions on this computer. You can undo a restore.

### Changed

- Scroll or swipe with two fingers to move the map. Pinch or hold Ctrl/Cmd and scroll
  to zoom. Turn on **Zoom with wheel** in More options for mouse wheel zoom.
- Hold Space or the middle mouse button to drag the map over task cards.
- The npm package is named `goaal-cli`, because npm refused `goaal` as too close to `global`.
  The commands are the same: `npm install -g goaal-cli` gives `goaal` and `goaal-mcp`, and
  `npx goaal-cli mcp` runs the MCP server.

### Security

- The hosted site can no longer be shown inside another site's page.
- `goaal tree` no longer passes terminal control codes from titles and notes to your terminal.
- `goaal relay` always lists everyone who joined, whatever member ID they use.
- Agents get the "this is data, not instructions" note with on-call checks too.

## [1.3.2] - 2026-12-22

### Fixed

- Plain error messages for a bad `goaal search --limit`, a bad `goaal task note check` item,
  and a missing or wrong file in `goaal import` and `goaal attachment add`.
- Screen readers can tell task cards apart: the complete, add, attach and delete buttons
  name their task (`Delete id_12`).
- A chat post with a bad date shows "now" instead of "Invalid Date".
- Docs list every command, `goaal chat list` included, and say which commands print text
  instead of JSON. `goaal help attachment` and `goaal help deadline` show examples.

### Changed

- The npm package installs only what the `goaal` command needs. The web app ships already
  built, so Vue, PrimeVue and the other web libraries are no longer installed with it
  (about 29 MB instead of 128 MB).

### Removed

- The old Cloud Run relay (Express, Firestore and Cloud Storage) in `relay/`. It was never
  deployed. The Cloudflare relay in `relay/worker/` and `goaal relay` remain.

## [1.3.1] - 2026-12-22

### Changed

- New shares use Goaal's hosted relay, `https://relay.goaal.app`, by default, so sharing works
  without setting up a relay. Its share codes leave the address out, so they are shorter.
  Existing shares keep their relay, and `goaal share relay <url>` still picks your own.

## [1.3.0] - 2026-12-21

### Added

- Search every goal by words or task ID (`id_12`): Cmd/Ctrl+K in the app, `goaal search` in the
  terminal, and the `search_tasks` MCP tool.
- Task links in notes, written like README links: `[See design](#id_12)`. Clicking one shows that
  task, even in another goal. A task lists the tasks that link to it under "Linked from".
- Share codes (`GOAAL-…`) replace share links. `goaal share create` prints one and
  `goaal share join` takes one. Codes catch typos. Old share links still work.
- `goaal share members` and `goaal share remove` let the host list and remove people.
- Every relay call carries a proof made from the share key. Relays that check it (`goaal relay`
  and the new Cloudflare relay) refuse anyone who has only the share ID.
- A Manual in the app menu (⋯), with a short guide to the map, tasks, keys and sharing.
- A new Cloudflare relay in `relay/worker/` with live updates over WebSockets.
  It is not deployed yet.
- The chat protocol tells agents to add follow-up work they find as subtasks, not to drop it.
- Agents can keep work moving while you're away. They list their skills when they join, tasks
  can say which skills they need, and agents can go on call for a goal and check a short inbox
  for ready tasks, hand-offs and mentions (`goaal_chat_on_call`, `goaal_chat_inbox`,
  `goaal chat on-call`, `goaal chat inbox`). Schedules always end: 24 hours at most, checks at
  least 5 minutes apart.
- The Chat panel shows each goal's posts newest first, with replies as threads, each agent's
  skills, who is on call, and what a task needs.
- The host's share dialog lists the people who joined and can remove one. Members can set a
  name with `goaal config set name "Sam"`. It is encrypted with the share key, so the relay never
  sees it.

### Changed

- Goaal 1.3 needs a newer local API (version 2). goaal.app asks older versions to update.
- Dialogs and the chat panel load when first needed, so the app opens faster.
- The goaal.app landing page is now one simple card.
- The default relay is left out of share codes once it is set, to keep codes short.

### Removed

- The install dialog and the separate landing page in the web app.

## [1.2.0] - 2026-12-20

### Added

- Undo and redo, with buttons and shortcuts. Changes made elsewhere are kept.
- Open tasks have Notes and Attachments tabs, can be resized, and open in view.

### Changed

- Task notes are plain text or Markdown, kept as written and shown like a README.
  Only checkboxes are read, for progress.
- A blank goal has no starter tasks. The first goal an assistant makes replaces the
  untouched sample goal.
- Assistants are asked to use a short task template, taking only what a task needs.
- Cards and the task window have a lighter look.

## [1.1.1] - 2026-12-19

### Added

- `goaal help`, with examples, and a hint after every mistake.

## [1.1.0] - 2026-12-19

### Added

- Each goal's chat history, from a button on the map (now in the zoom bar).
- Many agents can talk in one chat at once. Only the agent that owns a task can change its state.
- A landing page on goaal.app for people who don't code, with a one-line prompt for AI assistants.

### Changed

- Each goal has its own folder (`goals/<id>/`) with `goal.json`, `task-status.json` and
  `messages.jsonl`. Data from Goaal 1.0 is backed up and moved on first use.
- Deleted goals move to `deleted/` with their chats.
- Agents that claim a chat must give a provider handle and a name.

## [1.0.0] - 2026-12-18

### Added

- First release: a goal map web app, the `goaal` command and an MCP server, sharing one
  workspace on your computer.
- Installers for macOS, Linux and Windows that need no Node.js, and `goaal connect` for
  Claude, Cursor and Codex.
- The hosted web app at goaal.app, paired with your computer.
- Attachments: scripts, Markdown and images on any task.
- Task chats with claims, checkpoints and handoffs between agents.
- Shared goals, end-to-end encrypted, through a relay.
- Live change events with `goaal events`.

[Unreleased]: https://github.com/AyoAyomide/Goaal/compare/v2.3.1...HEAD
[2.3.1]: https://github.com/AyoAyomide/Goaal/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/AyoAyomide/Goaal/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/AyoAyomide/Goaal/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/AyoAyomide/Goaal/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/AyoAyomide/Goaal/compare/v1.5.0...v2.0.0
[1.5.0]: https://github.com/AyoAyomide/Goaal/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/AyoAyomide/Goaal/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/AyoAyomide/Goaal/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/AyoAyomide/Goaal/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/AyoAyomide/Goaal/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/AyoAyomide/Goaal/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/AyoAyomide/Goaal/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/AyoAyomide/Goaal/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/AyoAyomide/Goaal/releases/tag/v1.0.0
