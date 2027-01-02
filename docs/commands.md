# Commands

Most commands print JSON, so agents and scripts can read it. A few print plain text instead:
`goaal tree` prints a text tree. `start`, `connect`, `disconnect` and `uninstall`
print short sentences. `config get <key>` prints just the value, and `attachment read --raw` prints
the file's text as it is. Run `goaal help` for the full list,
or `goaal help <command>` (such as `goaal help task add`) for one command.

## Open Goaal

| Command | What it does |
| --- | --- |
| `goaal` or `goaal start` | Start the background app and open the web app. |
| `goaal config get` / `goaal config get name` | Show all settings, or one. |
| `goaal status` | Show whether the background app is running, and where. |
| `goaal stop` | Stop Goaal. Your goals are kept. |
| `goaal uninstall` | Remove Goaal. Your goals are kept unless you pass `--delete-data`. |

Goaal opens at [127.0.0.1:4317](http://127.0.0.1:4317) (change it with `--port` or `GOAAL_APP_PORT`).
Only this computer can open it. [goaal.app](https://goaal.app) is only for goals online, and can't
open the goals on your computer.

## Goals online

The same commands work with your goals online, also when you are a guest at [goaal.app](https://goaal.app).

| Command | What it does |
| --- | --- |
| `goaal auth login` | Connect this computer to your account, then use your goals online. |
| `goaal auth login --key` | The same with a key, such as for a guest. |
| `goaal auth status` | Show which goals are used, how this computer is connected, and whether that works. |
| `goaal auth logout` | Sign this computer out or forget the key, and use the goals on this computer. |
| `goaal use local` / `goaal use cloud` | Switch. This computer stays connected. |

- `goaal auth login` opens a page in your browser and prints a code. Check that the page shows the same code, then approve it. With `--no-open` it only prints the address, so you can open it on another device.
- A computer that does not use your goals online for 7 days must connect again.
- Make a key in the web app, under **More > Settings > MCP / CLI**. Agents use the same key.
- For a server that you host, use `goaal auth login --server https://goals.example.com`. When it has no sign-in service, goaal asks for a key.
- A script can give a key on stdin, with or without `--key`. Then no browser is needed. The key is never an option, because other programs could read it there.
- The sign-in or the key is saved in `~/.goaal/online.json`, which only you can read. Do not copy that file to another computer: a sign-in works on one computer only.
- Signing in and switching copy nothing. To copy goals, use `goaal export` or `goaal goal export`, and `goaal import`.
- `goaal mcp` follows the same choice, after you restart the agent.
- `--data-dir` always means the goals in that folder.
- `start`, `stop`, `config` and `events` are only for Goaal on your computer.

## Workspaces

Online, everything starts in **Drafts**. The people you invite there see all goals in it. A workspace is for only some goals and people,
and can have folders. The commands use your Drafts until you choose another place. Workspaces need a sign-in: `goaal auth login`.

```sh
goaal workspace                                   # show the place in use
goaal workspace list                              # all your workspaces, with their IDs and what you may do there
goaal workspace create "Team"                     # make one; you are its owner
goaal workspace rename "Team" "Crew"
goaal workspace use "Crew"                        # work there from now on
goaal workspace use drafts                        # go back to Drafts
goaal list --workspace "Crew"                     # use it for one command only
goaal workspace delete "Crew"                     # delete it with all its goals; it asks for the name first
goaal folder create "Clients"                     # make a folder in the workspace in use
goaal folder list
goaal folder put gl_kfm "Clients"                 # put a goal in a folder
goaal folder out gl_kfm                           # take it out again
goaal folder rename "Clients" "Customers"
goaal folder delete "Customers"                   # delete the folder and the goals in it (--yes to skip the question)
goaal move gl_kfm --to "Crew"                     # move a goal from the place in use to a workspace
goaal move gl_kfm gl_abc --to "Crew" --folder "Clients"
goaal move gl_kfm --workspace "Crew" --to drafts  # move it back
```

- Name a workspace or a folder by its ID or its exact name. When two have the same name, use the ID.
- `--workspace` works with every command for goals online, and wins over `goaal workspace use`.
- Nothing brings a deleted workspace back. A script must give its exact name: `goaal workspace delete ws_1 --confirm "Crew"`.
- People in a workspace can have the read permission, the write permission or both. Write does not include read. Only the owner can
  delete goals, folders and the workspace, and move goals out.
- Drafts of someone who invited you have their name, such as `"Kim's Drafts"`. `drafts` always means your own.
- A computer can have less than you have. Set that in the app, under **People > Computers and apps**. It counts for everything that
  uses `goaal` there, also for you. It stays when the computer connects again. A computer that you gave another name counts as
  a new one, and two with the same name share their access.
- `goaal mcp` takes the workspace in use when it starts, and stays there. Restart the agent after you choose another one. To keep an
  agent in one workspace, let it start `goaal --workspace <ID> mcp`.
- When you can't use the chosen workspace anymore, the commands stop with an error. They never go to Drafts by themselves.
- The choice is saved in `~/.goaal/online.json`. `goaal auth logout`, or a sign-in with another account, forgets it.
  The command says so when you are in Drafts again.
- Stop sharing a goal before you move it.

## Goals and tasks

```sh
goaal goal create "Move to a new home"            # start a goal (--template blank, webapp, skill or fitness)
goaal goal rename "Move to Leeds" --tab gl_kfm    # rename a goal
goaal list                                        # goals and their IDs, and for goals online their place and folders
goaal tree gl_kfm                                 # the tasks in a goal, with their IDs
goaal tree gl_kfm --outline                       # only the titles of open tasks (--finished adds the finished ones)
goaal tree --task gl_kfm2                         # only one task and everything under it
goaal task work gl_kfm2                           # one task in full: notes, rules, subtasks, progress and next step
goaal search passport                             # find tasks in any goal by words or ID
goaal search passport --limit 5                   # show at most 5 results (default 50)
goaal task rule add gl_kfm "Ask before paying"    # a rule agents must follow in the whole goal
goaal task add "Find a place" --parent gl_kfm     # add a task (--notes "..." to add notes)
goaal task assign gl_kfm2 --agent claude-code:max # say who should do a task (or --person "Sam", --clear)
goaal search --agent claude-code:max              # list the tasks assigned to an agent
goaal task toggle gl_kfm2 --done                  # finish a task
goaal goal review gl_kfm --on                     # let finished work wait for your OK (--off to stop)
goaal task review gl_kfm2                         # move a finished task to Review
goaal task review gl_kfm2 --back --reason "Add a test"  # send it back
goaal search --state review                       # list the tasks waiting for you
goaal task note add gl_kfm2 "Bring ID" --check    # add a checkbox to its notes
goaal task note check gl_kfm2 1 --done            # tick its first checkbox (--undone to untick)
goaal task note set gl_kfm2 "New notes"           # replace all its notes ("" clears them)
cat notes.md | goaal task note set gl_kfm2 -      # read the new notes from stdin
goaal task collapse gl_kfm2                       # hide the tasks under it on the map (--expand to show)
goaal task rename gl_kfm2 "Find a flat"
goaal task move gl_kfm5 gl_kfm2                   # put a task under another task, with everything under it
goaal task move gl_kfm5 gl_kfm --position 1       # put it first at the top level of the goal
goaal task delete gl_kfm2                         # deletes the task and everything under it
goaal deadline set 2027-03-01T17:00:00Z --tab gl_kfm
goaal deadline clear --tab gl_kfm                 # remove the deadline
goaal goal export gl_kfm --output goal.json       # save one goal to a new file
goaal import goal.json                            # add it to your goals, here or on another computer
goaal goal close gl_kfm                           # delete a goal
```

IDs come from `list`, `tree` or `search`. `gl_kfm` is a goal, and `gl_kfm12` is its task 12.
IDs from before, such as `id_12`, still work: the command says what the ID is now. If an ID fits two tasks, it lists both.

## Notes and links

Notes are plain text or Markdown, shown like a README.

- `- [ ] step` is a checkbox. Ticked boxes count toward progress.
- `[See design](#gl_kfm12)` links to another task, even in another goal. A task lists the tasks that link to it under "Linked from".

## Attachments

```sh
goaal attachment add gl_kfm2 ./plan.md
goaal attachment list gl_kfm2
goaal attachment read gl_kfm2 <attachment-id> --raw
goaal attachment save gl_kfm2 <attachment-id> ./copy.md
goaal attachment remove gl_kfm2 <attachment-id>
```

Scripts, Markdown and images (PNG, JPEG, GIF, WebP). Scripts are shown as text and never run.
Limits: 256 KB per text file, 1 MB per image, 32 files per task.

## AI agents

```sh
goaal connect                                     # every agent found on this computer
goaal connect claude                              # Claude Code and Claude Desktop
goaal connect cursor
goaal connect codex
goaal connect --print                             # settings to paste into any other MCP app
goaal disconnect                                  # undo connect
goaal mcp                                         # run the MCP server over stdio
```

Restart the agent after connecting or upgrading. Claude Desktop can also install `goaal.mcpb`
from a [release](https://github.com/AyoAyomide/Goaal/releases).

Task chats have their own commands under `goaal chat`. `goaal chat list` lists them, each with its
revision, status and owner. See [agent-chat.md](agent-chat.md).

## Sharing

`goaal share create`, `join`, `status`, `members`, `remove`, `stop`, `leave`, `sync` and `relay`.
See [sharing.md](sharing.md).

## Your data

- Goals live in `~/.goaal/`: goals, tasks and chats in the databases `control.db` and `shard_0.db`, and images and
  earlier versions of goals in `files/`. All of these belong together. A new version is in the database for the first minutes.
- A deleted goal is kept for 30 days, with its chats. A backup goes to `backups/` before anything is deleted.
  To restore one, copy it over `workspace.json`.
- The first save of each day also copies the databases to `backups/control-<date>.db` and `backups/shard_0-<date>.db`. The newest
  seven of each stay. To go back to a day, stop Goaal and your AI apps, and delete the files that end in
  `-wal` or `-shm`, and copy both files of that day over `control.db` and `shard_0.db`. `GOAAL_BACKUPS` sets how many days are kept.
  Leave `files/` as it is. Versions that those days need stay in it.
- To copy the folder by hand, stop Goaal first, so that the databases are complete.
- Use `--data-dir <folder>` or `GOAAL_DATA_DIR` for another folder. Use the same one for every agent: `goaal --data-dir <folder> connect`.
  Keep it on this computer. A synced folder (iCloud, Dropbox) or a network drive can damage the databases.
- A goal can be 1.5 MB, without its images. Up to Goaal 2.0 it was 5 MB. A goal that is bigger still opens, but it only
  saves changes that make it smaller. Goaal says which goals these are when it moves them.
- Goaal 2.0 and older kept goals in `goaal.db` or in files. The first start after the update moves them, and keeps a full copy
  in `backups/before-shards-<date>/`. Goals that were deleted before are kept for 30 more days. If the move fails, nothing changes
  and Goaal says why. To go back to such a version, stop Goaal and your AI apps, move `workspace.json`, `control.db`,
  `shard_0.db` and `files` away, and copy that folder's contents back. Later changes are not in it.
- `goaal export --output backup.json` saves a backup of all goals in a new file. Without `--output`, it is printed. `goaal import backup.json` adds them back
  (`--replace` replaces all goals).
- `goaal goal export gl_kfm --output goal.json` saves only that goal, with its notes, images and files. `goaal import goal.json` adds it
  next to the others.
- In the app, **More > Export goal** and **More > Import goal** are for one goal. **More > Settings** has **Export workspace** and
  **Import workspace**, for all goals. There, an import replaces all goals, and the app asks first.
- Chats and earlier versions of goals are not in these files.
- If an image of the goal can't be found, the file with one goal leaves it out, and Goaal names it.
- Rules in an imported file apply only after you agree to them, because a file can come from anyone.
- Only this computer's copy of the app and paired browsers can use your goals. Other websites are refused.
  Don't expose Goaal to a network.

## Live events

While Goaal runs, `goaal events` (or `GET /api/events`, server-sent events) prints one JSON line
each time goals or chats change, so other programs can react. `goaal events --once` exits after the first change.
