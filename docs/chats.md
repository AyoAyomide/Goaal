# Task chats and agent handoffs

Chats are stored in `chats.json` next to `workspace.json`. The CLI and MCP share
messages, ownership, decisions, checkpoints, and next steps. They work even when
the web preview is stopped. While the preview runs, chat writes emit `tick` events.

Start with `goaal chat protocol` or the MCP tool `goaal_chat_get_protocol`. The
[JSON protocol](../protocol/chat-protocol.json), [storage schema](../protocol/chat.schema.json),
and [sample conversation](../protocol/chat.example.json) are included in install packages.
The sample is fictional; it is not live work.

## Create a task chat

Create or select a task with the existing goal/task commands, then read the current
chat revision and record the user's request:

```sh
goaal chat list
goaal chat create id_12 --request "Fix task sorting" --accept "Tasks appear in the saved order" --user sam --revision 0
goaal chat show id_12
```

Replace `id_12` with a real task ID and `0` with the revision returned by `chat list`.
Repeat `--accept` for more acceptance criteria and `--constraint` for limits on the
work. Only one chat can exist per task. Full task IDs and chat IDs also work.

## Start or resume work

```sh
goaal chat start id_12 --agent agent-a --revision 1
goaal chat renew id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>'
```

Use the latest revision returned by every successful command. Starting claims the
task and returns its conversation, linked task, project context, last checkpoint,
and `checkpointDraft`. It does not launch an agent process. Read the original user
request, checkpoint, and `unreadMessages` before acting. Check the actual files and
any uncertain operations before repeating work.

A claim lasts **120 seconds**. Renew about every **30 seconds**, including while
long tools run. `chat start`, `chat claim`, and `chat resume` are aliases. They claim
ready work or recover an expired claim. A valid claim owned by another agent is
rejected. Stop new actions if your lease expires or renewal fails.

## Messages and checkpoints

```sh
goaal chat send id_12 --user sam --text "Please preserve the saved order." --request-id user-message-1 --revision '<latest-revision>'
goaal chat send id_12 --agent agent-a --lease '<lease-id>' --text "Found the sorting code." --request-id progress-1 --revision '<latest-revision>'
goaal chat show id_12
```

Use `--reply-to` to answer an earlier message, and `--type question`, `answer`,
`decision`, `error`, or `progress` to describe it. A tool message uses `--tool` with
its owning `--agent` and `--lease`. User messages need no lease. Reusing a request
ID with identical content returns the original message without adding another;
changed content with the same ID is rejected.

Save the latest response's `checkpointDraft` object to `checkpoint.json`. Edit its
summary, completed steps, next step, blockers, decisions, checks, artifacts, and
pending operations. Keep `throughMessageId` from that response. Then save progress
or hand it off:

```sh
goaal chat checkpoint id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>' --file checkpoint.json
goaal chat handoff id_12 --agent agent-a --lease '<lease-id>' --revision '<latest-revision>' --file checkpoint.json
```

Reread before each write: a checkpoint save adds a message and changes the revision.
If newer messages arrive, old revisions and checkpoint cursors are rejected. Read
and review them before preparing a new checkpoint. `--file -` reads JSON from stdin.
Create/checkpoint/handoff accept `--context context.json` to save `projectRoot`,
`branch`, `baseCommit`, `workingTreeSummary`, and `relatedFiles` for code work.

A handoff saves the checkpoint and releases the claim in one write. Another agent
can then read and resume it:

```sh
goaal chat show id_12
goaal chat resume id_12 --agent agent-b --revision '<latest-revision>'
```

Use `chat handoff --blocked` with a nonempty blockers list if work cannot continue.
User controls are `chat pause`, `chat unpause` (also `unblock`), and `chat cancel`;
each requires `--reason` and `--revision`, and accepts `--user`. Unpause/unblock
returns the task to ready; an agent must then claim it. Paused or cancelled tasks
are never reclaimed automatically. If a command's response is lost, use `chat show`
to inspect the actual state and recover the current lease before trying again.

## Complete work

Use `chat complete` with `--agent`, `--lease`, `--revision`, and `--file`. Its
checkpoint must have `nextStep: null`, no blockers or unfinished operations, and
a passed check with evidence for each acceptance criterion. A check's `name` must
exactly match its criterion; all recorded checks must pass. Goaal records evidence
supplied by the agent; it does not execute those checks itself.

Completing a chat does not toggle the Goaal task's completion flags. Use
`goaal task toggle <task-id> --done` separately only when its entire subtree is
finished: that command completes descendants and checklists too.

## MCP tools

| CLI | MCP tool |
| --- | --- |
| `chat protocol` | `goaal_chat_get_protocol` |
| `chat list` / `chat show` | `goaal_chat_list_threads` / `goaal_chat_get_thread` |
| `chat create` / `chat send` | `goaal_chat_create_thread` / `goaal_chat_append_message` |
| `chat start`, `claim`, or `resume` | `goaal_chat_claim_task` |
| `chat renew` | `goaal_chat_renew_claim` |
| `chat checkpoint` / `chat handoff` | `goaal_chat_save_checkpoint` / `goaal_chat_release_task` |
| `chat pause` / `chat unpause` / `chat cancel` | `goaal_chat_pause_task` / `goaal_chat_resume_task` / `goaal_chat_cancel_task` |
| `chat complete` | `goaal_chat_complete_task` |

**Reconnect an existing MCP client after upgrading** so it loads the new tools.
MCP uses `expectedRevision`, `agentId`, and `leaseId` where CLI flags use
`--revision`, `--agent`, and `--lease`. The tool schemas describe every input.

All mutations use a shared file lock and atomic replacement. The global chat
revision is separate from the workspace revision. Reads do not reset corrupt
files; deleted tasks retain their chat history but cannot be claimed. Back up
`chats.json` alongside `workspace.json`; workspace export covers goals, not chats.
History is capped at 10 MB and messages at 20,000 characters, with explicit errors
instead of silent deletion.

Goaal trusts local callers: author IDs are labels, not accounts. Leases coordinate
chat updates; they do not stop an agent editing files or using other tools. Reading
a chat or receiving a tick is not permission to perform unrelated work. There is
no browser chat panel or chat HTTP API yet.
