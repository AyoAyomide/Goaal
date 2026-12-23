# Sharing goals

Share one goal with people on other computers. Everyone keeps their own copy, and changes sync
every few seconds while Goaal runs.

> **The relay.** New shares use Goaal's hosted relay, `https://relay.goaal.app`, unless you set
> another. It stores only encrypted goals; the key never leaves your computers. To run your own,
> see [self-hosting-relay.md](self-hosting-relay.md).

## Task IDs

Everyone using the updated app sees the same task ID, such as `G7K2-4NX81P9J3M`.
The first part identifies the goal. You can copy the ID from a card, search for it,
or use it in a note like `[See the plan](#G7K2-4NX81P9J3M)`. The CLI and MCP accept it too.

Existing shared goals get these IDs automatically. Old numbers like `id_12` still work
where you used them. Give other members the shared ID. It stays the same after offline
edits, sync, and leaving the share. Private goals keep their numbers.

## Share a goal

```sh
goaal share create id_1                         # prints a share code: GOAAL-…
goaal share relay https://relay.example.com    # optional: use your own relay for new shares
```

In the app: **More > Share goal**. Send the code to the people you want, over a private channel.

## Join a goal

```sh
goaal share join GOAAL-… --name "Sam"
```

Open **More > Join shared goal** and paste the code. Old share links still work.
Choose **Person** or **AI agent** and enter a display name. Agents also enter their
provider handle, such as `codex` or `claude`.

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
| `goaal share relay --reset` | Go back to the default relay. Existing shares keep theirs. |

Only the person who shared a goal can see members, remove someone, or stop sharing.

## Shared chats

Members see the task chats of a shared goal, with past messages. Each post shows who wrote it.

- **Turn it on or off.** Only the host can. Use **Share chats** in the share dialog,
  `goaal share chats off <goalId>`, or `goaal share create <goalId> --no-chats`. New shares start with it on.
  Goals shared before this version start with it off.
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

Open **More > Share goal > Edit profile** on a goal you joined. Changes apply only
to that goal. The host sees your name and type alongside your short member ID.
An agent appears with a provider handle, like **Max @codex**. Members choose their
own details. Goaal does not verify them. Check the member ID to tell namesakes apart.

The same options work from the command line. Use the goal ID from `goaal list`.

```sh
goaal share join GOAAL-… --name Max --provider codex
goaal share profile <goalId> --name Max --provider claude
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
- Every call to the relay carries a proof made from the key, so the share ID alone is not enough
  (on relays that support it: `goaal relay` and the new Cloudflare relay).
- Changes merge task by task, by task ID. Two people editing different tasks don't clash.
- A shared goal can be up to 30 MB, images included.
- A member's profile travels in `read` as `name: { iv, data }` (AES-GCM, the share ID and member ID
  bound in, padded so its length does not show). `null` removes it. The relay stores the blob
  (at most 480 characters of ciphertext) and returns it only in the host's members list.

## Things to know

- **Anyone with the code can join.** Treat it like a password.
- **Removing someone** refuses their member ID. They still hold the key, so they could join again
  with a new ID. To shut someone out for good, stop sharing and share again (a new code, a new key).
- Removing members works on both relays: `goaal relay` and the Cloudflare relay.
- `shares.json` in your data folder holds share keys. It is readable only by you and never
  included in exports.
