# Sharing a goal

Share one goal with people on other computers. Everyone keeps their own copy in
their own Goaal, and changes sync both ways every few seconds while Goaal runs.
Your other goals stay private. No accounts are needed: the invite link is the access.

## Share

In the web app, open the goal, choose **More (⋯) → Share goal**, and choose
**Create invite link**. Or from the terminal:

```sh
goaal share create <goal-id>
```

The first time, enter a relay address (see [The relay](#the-relay)), or set one with
`goaal share relay https://relay.example.com`. Goaal remembers it.

Send the link only to people you trust: anyone with it can read and edit the goal.

## Join

Choose **More (⋯) → Join shared goal** and paste the link, or run:

```sh
goaal share join "https://relay.example.com/v2/s/…#k=…"
```

## See who is working on it

The person who shared the goal sees **people joined** and **working now** (synced in
the last 30 seconds) in the Share dialog and next to the goal's progress, or with
`goaal share status`. Only the host can see this.

## Stop sharing

Only the person who shared the goal can stop sharing: **Share goal → Stop sharing**,
or `goaal share stop <goal-id>`. The relay deletes its copy and the link stops
working. Everyone keeps their own copy, which becomes a normal private goal, and is
told that sharing stopped. Deleting the goal you shared also stops sharing.

Someone who joined can leave instead (`goaal share leave <goal-id>`, or **Leave** in
the Share dialog). They keep their copy; nobody else is affected. Copies people already
synced cannot be taken back.

## How changes merge

Changes merge task by task, like edits from two browser tabs: tasks added by different
people all survive, a deleted task stays deleted, and when two people change the same
field the later save wins. Notes, checklists, deadlines, and attachments (including
images) are shared. Short IDs such as `id_12` are numbered separately on each computer.

## Privacy

The goal is encrypted (AES-256-GCM) on your computer before it is sent. The key is the
part of the link after `#`, which is never sent to the relay, so the relay stores only
ciphertext plus when each member last synced. Links and keys are saved in
`shares.json` in your data folder, readable only by you, and are never exported.

## The relay

Both computers must reach the same relay. New shares use, in order: `--relay`,
`GOAAL_RELAY_URL`, the relay you set with `goaal share relay <url>` or last used, then
Goaal's built-in default. Existing shares keep the relay they were created on.

- **Hosted service:** [`relay/`](../relay/README.md) is a Cloud Run service (Firestore
  and Cloud Storage) built from a micro-service template. Deploy it once and set its
  address as Goaal's default so nobody has to enter one.
- **Your own machine or network:** `goaal relay --port 8787 --host 0.0.0.0
  --relay-dir /var/lib/goaal-relay` runs the same protocol from Goaal itself. Put it
  behind HTTPS (for example with Caddy or nginx) to use it over the internet.

Goaal refuses `http://` relays except on `localhost`. Both relays cap requests at 30 MB
and shares at 100 members. The hosted service also rate-limits requests and new shares
per address. Shared goals sync while the Goaal app is running (`goaal`).
