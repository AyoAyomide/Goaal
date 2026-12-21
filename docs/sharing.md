# Sharing goals

Share one goal with people on other computers. Everyone keeps their own copy, and changes sync
every few seconds while Goaal runs.

> **The relay.** New shares use Goaal's hosted relay, `https://relay.goaal.app`, unless you set
> another. It stores only encrypted goals; the key never leaves your computers. To run your own,
> see [self-hosting-relay.md](self-hosting-relay.md).

## Share a goal

```sh
goaal share create id_1                         # prints a share code: GOAAL-…
goaal share relay https://relay.example.com    # optional: use your own relay for new shares
```

In the app: **More > Share goal**. Send the code to the people you want, over a private channel.

## Join a goal

```sh
goaal share join GOAAL-…
```

In the app: **More > Join shared goal**, then paste the code. Old share links still work.

Codes ignore case, spaces and dashes, and have a check that catches typos.

## Manage a shared goal

| Command | What it does |
| --- | --- |
| `goaal share status` | List shared goals. For goals you shared: how many joined and are online. |
| `goaal share members [goalId]` | List who joined a goal you shared, by name (when they set one) and member ID. |
| `goaal share remove <memberId> [goalId]` | Remove one person. They keep their copy. |
| `goaal share stop [goalId]` | Stop sharing a goal you shared. Everyone keeps their own copy. |
| `goaal share leave [goalId]` | Stop syncing a goal someone shared with you. Your copy is kept. |
| `goaal share sync` | Sync now. The background app also syncs every few seconds. |
| `goaal share relay --reset` | Go back to the default relay. Existing shares keep theirs. |

Only the person who shared a goal can see members, remove someone, or stop sharing.

## Your name

The person who shared a goal sees who joined. To show them your name instead of
"Member abcdefgh", set it once on your computer:

```sh
goaal config set name "Sam"
```

`goaal config set name ""` removes it. There is no default: with no name set, nothing is sent.
A new name reaches the host on the next sync. Names are trimmed and cut to 60 characters.

Your name is encrypted with the share key, like the goal, so the relay cannot read it. Only the
host's computer decrypts it. Relays that do not know names just ignore it.

## How it works

- Your computer encrypts the goal (AES-GCM) before it leaves. The key is in the share code and
  never reaches the relay. The relay stores only ciphertext.
- Every call to the relay carries a proof made from the key, so the share ID alone is not enough
  (on relays that support it: `goaal relay` and the new Cloudflare relay).
- Changes merge task by task, by task ID. Two people editing different tasks don't clash.
- A shared goal can be up to 30 MB, images included.
- A member's name travels in `read` as `name: { iv, data }` (AES-GCM, the share ID and member ID
  bound in, padded so its length does not show). `null` removes it. The relay stores the blob
  (at most 480 characters of ciphertext) and returns it only in the host's members list.

## Things to know

- **Anyone with the code can join.** Treat it like a password.
- **Removing someone** refuses their member ID. They still hold the key, so they could join again
  with a new ID. To shut someone out for good, stop sharing and share again (a new code, a new key).
- Removing members needs a relay that supports it: `goaal relay` or the Cloudflare relay.
  The older Cloud Run relay in `relay/` does not.
- `shares.json` in your data folder holds share keys. It is readable only by you and never
  included in exports.
