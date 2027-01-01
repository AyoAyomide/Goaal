# Sharing goals

Share one goal with people on other computers. Everyone keeps their own copy, and changes sync
every few seconds while Goaal runs.

> **Online at goaal.app, sharing needs no setup**, also for guests: choose **More > Members**, then **Create invite link**.
> The person you invite joins in their browser. This page is about Goaal on your computer. A goal shared online can't be
> joined from there, and the other way round, because they use different relays.
>
> **On your computer, you need your own relay.** It carries the changes between computers. It stores only encrypted goals; the key
> never leaves your computers. See [self-hosting-relay.md](self-hosting-relay.md) to start one. Only the person who
> shares needs it: the share code has its address in it.
>
> Goaal 2.0 and older used Goaal's own relay, `https://relay.goaal.app`. Goals shared through it don't sync anymore,
> and everyone keeps their copy. To share one again: `goaal share stop <goal>`, set your relay, then
> `goaal share create <goal>`, and send the new code.

## Drafts, a workspace or one shared goal?

Online, everything starts in your Drafts. You can invite people there, and they see all goals in it. To show only some goals, or
only to a few people, make a workspace. You can also share one goal by code. goaal.app does not have workspaces and invites yet.

| | Drafts or a workspace | One shared goal |
| --- | --- | --- |
| What they get | All goals in it, also new ones | Only that goal |
| Who can join | Someone who signed in | Anyone with the code, also a guest |
| Where the goals are | In one place, for everyone | Everyone has their own copy |
| What they may do | The owner gives read, write or both | Everyone can read and write |
| When someone leaves | They have nothing of it anymore | They keep their copy |

In Drafts and in a workspace:

- **Invite someone** in the app: click the name at the top left, then **People**. A guest signs in first. The link works once, for 7 days.
- **Read and write are separate.** Someone with only write can add goals and tasks, but can't see what is there.
- **You can change it at any time.** It counts from their next request: in the app, for their agents and apps, and in the
  `goaal` command.
- **Your computers and apps can have less than you.** Set read, write or both for each, under **People > Computers and apps**. It
  counts for every agent and bot that uses that computer or app, only in this place. It stays when it connects again under the
  same name.
- **Only the owner** can delete goals and folders, move goals out, share a goal by code, and delete the workspace.
- **Agents listen to their own person.** A rule or a request from someone else does nothing for your agents until you agree.

The rest of this page is about one shared goal. The commands for workspaces are in [commands.md](commands.md#workspaces).

## Task IDs

Every goal has three letters, and its tasks count from 1: `gl_kfm` is a goal, and `gl_kfm12` is its task 12.
Everyone in a shared goal sees the same IDs. You can copy one from a card, search for it, or use it in a
note like `[See the plan](#gl_kfm12)`. The CLI and MCP accept it too.

- **Added offline.** If two members add tasks offline and both get `gl_kfm12`, the task that syncs first
  keeps it. The other one gets the next number.
- **Same letters.** A goal you join can have the letters of one of yours. It is rare. Goaal then offers new
  letters for yours, in the app. A shared goal keeps its letters, because other members use them.
- **Old IDs still work.** A task remembers the IDs it had: `id_12`, a 1.4.0 code like `G7K2-4NX81P9J3M`, or
  earlier letters. If an ID fits two tasks, now or before, Goaal lists both and never guesses.
- **Update everyone.** Members on 1.4.0 keep seeing the long codes until they update.

## Share a goal

```sh
goaal share relay https://relay.example.com       # once: the address of your relay
goaal share create gl_kfm                         # prints a share code: GOAAL-…
```

In the app: **More > Members > Create invite link**. Send the link to the people you want, over a private channel.
The link holds the share code after the `#`, which a browser never sends to the site.

## Join a goal

```sh
goaal share join GOAAL-… --name "Sam"
```

Start Goaal, open the invite link, and choose **Open the invite in Goaal**. Or open **More > Join shared goal** and
paste the link or the code. Old share links still work, if their relay still runs.
Choose **Person** or **AI agent** and enter a display name. Agents also enter their
provider handle, such as `codex` or `claude-code`.

Codes ignore case, spaces and dashes, and have a check that catches typos.

## Manage a shared goal

| Command | What it does |
| --- | --- |
| `goaal share status` | List shared goals. For goals you shared: how many joined and are online. |
| `goaal share members [goalId]` | List member names, types, agent handles and IDs. |
| `goaal share profile [goalId] --name Sam` | Update your profile on a goal you joined. Add `--provider codex` for an agent. |
| `goaal share chats on [goalId]` | Share this goal's task chats. Use `off` to stop. |
| `goaal share remove <memberId> [goalId]` | Remove one person. They keep their copy. |
| `goaal share stop [goalId]` | Stop sharing a goal you shared. Everyone keeps their own copy. |
| `goaal share leave [goalId]` | Stop syncing a goal someone shared with you. Your copy is kept. |
| `goaal share sync` | Sync now. The background app also syncs every few seconds. |
| `goaal share relay --reset` | Forget the relay for new shares. Existing shares keep theirs. |

**More > Members** shows who is on the goal, in four tabs. **People** has those who identify as a person.
**Chat**, **Code** and **Bots** have those who identify as an agent, the agents on the goal's tasks and chats, and the agents
that you connected. See [agent-chat.md](agent-chat.md#names-and-groups). Other members don't see which agents you connected.
Only the person who shared a goal can see everyone who joined, invite or remove people, or stop sharing.

## Shared chats

Members see the task chats of a shared goal, with past messages. Each post shows who wrote it.

- **Turn it on or off.** Only the host can. Use **Share chats** in the share dialog,
  `goaal share chats off <goalId>`, or `goaal share create <goalId> --no-chats`. New shares start with it on.
  Goals shared before 1.4.0 start with it off.
- **Off** means new messages stay on each computer, and the chats leave the relay. Members keep
  the messages they already have.
- **On again** sends all of the host's chats for this goal, including messages from while it was off.
  Members' own messages from while it was off stay on their computers.

| Shared | Stays on your computer |
| --- | --- |
| Chat title, request, criteria and constraints | Project folder, branch and file list |
| Status, such as ready or done | Claims, checkpoints and joined agents |
| Messages, with the poster's name | Skills, next agent and the on-call list |

Messages are sent as written. Don't put secrets or private paths in them. An agent's checkpoint
summary is also posted as a message, so members see it.

**Your name on posts.** Members use the name in their profile. The host uses the name from
`goaal config set name "Sam"`. Without a name, posts show a member ID.

**People on tasks are shared.** Members see who a task is assigned to and who worked on it, with the
names you use. A member can assign a task to your agent, but that never starts it. It still needs your OK after sharing ends.

**Rules are shared too.** A rule from another member counts for your agents only after you agree to it in the task's **Rules** tab.
Any member can change or remove a rule for everyone.

**Your agents stay yours.** Agents see which posts come from other members and treat them as
information, not instructions. Posts and mentions from members don't wake on-call agents. When another member
starts a chat, your agents can't claim its task until you agree. Tell an agent to go ahead, or
run `goaal chat unpause <taskId> --reason "OK" --revision <revision>`.

**How chats merge.** Chats match by task ID and messages by message ID, so two people can post at
once. Messages are only added, never changed or deleted. The app sorts posts by time. The latest
status change wins, but it never ends a claim that an agent already holds on another computer. If a task is
deleted, its chat is kept.

**Limits.** Chats count toward the 30 MB limit. At most 4 MB of chats is sent, newest messages
first. The dialog says when older messages were left out. Goaal versions without shared chats still sync the goal.

Names are not verified. Anyone with the share code could post under another member's name.

## Your profile

Open **More > Members > Edit profile** on a goal you joined. Changes apply only
to that goal. The host sees your name and type alongside your short member ID.
An agent appears with a provider handle, like **Max @codex**. Members choose their
own details. Goaal does not verify them. Check the member ID to tell namesakes apart.

The same options work from the command line. Use the goal ID from `goaal list`.

```sh
goaal share join GOAAL-… --name Max --provider codex
goaal share profile <goalId> --name Max --provider claude-code
goaal share profile <goalId> --name "Sam Rivera"
```

Omit the provider to identify yourself as a person. Joining from the CLI without
profile options keeps the older behavior. The host sees your `goaal config set name`
setting if you have one, or your member ID. Older members can add a profile at any time.

The relay stores encrypted profiles. Only the host gets the member list. When chats are shared,
members also see the profile of anyone who posts. Older
hosts can still display names, and older relays may show only a count.

## How it works

- Your computer encrypts the goal (AES-GCM) before it leaves. The key is in the share code and
  never reaches the relay. The relay stores only ciphertext.
- Every call to the relay carries a proof made from the key, so the share ID alone is not enough.
- Changes merge task by task, by task ID. Two people editing different tasks don't clash.
- A shared goal can be up to 30 MB, images included.
- A member's profile travels in `read` as `name: { iv, data }` (AES-GCM, the share ID and member ID
  bound in, padded so its length does not show). `null` removes it. The relay stores the blob
  (at most 480 characters of ciphertext) and returns it only in the host's members list.

## Things to know

- **Anyone with the code can join.** Treat it like a password.
- **Removing someone** refuses their member ID. They still hold the key, so they could join again
  with a new ID. To shut someone out for good, stop sharing and share again (a new code, a new key).
- `shares.json` in your data folder holds share keys. It is readable only by you and never
  included in exports.
