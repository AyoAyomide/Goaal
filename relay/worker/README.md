## About

Goaal share relay on Cloudflare Workers. It replaces the Cloud Run relay in `relay/`
(Express + Firestore + Cloud Storage) and speaks the same `/v2` protocol, plus:

- **Live updates.** Each share is one private room: a Durable Object
  (`ROOMS.idFromName(shareId)`). Members keep a WebSocket open to their room and hear at once
  when someone saves. The room uses the WebSocket Hibernation API, so an idle room is evicted
  from memory and costs almost nothing while its sockets stay open.
- **Proof of key.** The share ID alone is not enough. Every call carries a proof derived from
  the key; the key itself never reaches the relay. A wrong proof gets the same answer as a
  share that does not exist.
- **Removing people.** The host can remove one member.

The relay stores only ciphertext. Encrypted goals are R2 objects; the share record
(members, current version, verifier, host token hash, times) is in the room's own storage.

## Service provided

All answers use the envelope `{ code, data, success }`. Errors: `success: false` and
`data.errors`.

| Route | Body | Headers | Response data | Notes |
| --- | --- | --- | --- | --- |
| `GET /v2/status` | none | | `status`, `sockets: true` | Goaal opens sockets only when `sockets` is true. |
| `GET /v2/s/:shareId` | none | | plain text | Where an old share link lands. |
| `POST /v2/share/create` | `shareId`, `memberId`, `payload: { iv, data }`, `verifier` | | `shareId`, `hostToken`, `version: 1` | `409` if the ID is taken. `hostToken` is returned once, stored as a SHA-256 hash. |
| `POST /v2/share/read` | `shareId`, `memberId`, `knownVersion`, optional `name` | proof | `version`, `payload` or `null` | Joins on first read. `403` when full or removed. `name` is the member's encrypted display name (`{ iv, data }`, at most 480 characters of `data`); `null` removes it. |
| `POST /v2/share/update` | `shareId`, `memberId`, `baseVersion`, `payload` | proof | `version` | `409` with the current `version` if someone saved first. Host or joined members only. |
| `POST /v2/share/members` | `shareId` | proof, host token | `joined`, `online`, `list: [{ memberId, joinedAt, online, name? }]` | Host only. `name` is returned as stored; only the host can decrypt it. The host is not counted. |
| `POST /v2/share/remove` | `shareId`, `memberId` | proof, host token | `removed` | Host only. Closes that member's socket and refuses their member ID from now on. |
| `POST /v2/share/stop` | `shareId` | proof, host token | `stopped` | Host only. Closes every socket, deletes the room's storage and every R2 object of the share. |
| `POST /v2/share/leave` | `shareId`, `memberId` | proof | `left` | |
| `GET /v2/share/socket/:shareId` | WebSocket upgrade | `Sec-WebSocket-Protocol` | messages below | Host or joined members only. |

**Proof** (see `deriveRoomAuth` in `cli/server/share-crypto.ts`):

```
proof    = HKDF-SHA256(key, salt = UTF-8 share ID, info = "goaal-room-auth-v1"), 32 bytes, base64url
verifier = SHA-256(proof bytes), base64url
```

The host sends `verifier` once, at create. Every later HTTP call sends
`Authorization: Goaal <proof>`. The socket sends it in `Sec-WebSocket-Protocol`, never in the
URL (URLs end up in logs): `goaal-v1, goaal-auth.<proof>, goaal-member.<memberId>`. The relay
answers with `goaal-v1`. It compares SHA-256(proof) with the verifier in constant time. Host
calls also need `x-host-token`, as on the other relays.

**Socket messages** (server to client, JSON, only to sockets of that room):

| Message | When |
| --- | --- |
| `{ "type": "version", "version": 7 }` | Someone else saved. Read it with `POST /v2/share/read`. Big payloads never go over the socket. |
| `{ "type": "members", "joined": 2, "online": 1 }` | Someone joined, left, was removed, or connected or disconnected. |
| `{ "type": "ended", "reason": "removed" \| "stopped" \| "left" \| "replaced" }` | Sent just before the room closes the socket (codes 4003 removed, 4004 stopped, 4005 left, 4006 replaced by a newer socket of the same member). |

The client may send `ping`; the room answers `pong` without waking up. Anything else
closes the socket (1008).

**Removing someone** refuses their member ID. Everyone in a share holds the same key, so a
removed person who still has the code could join again under a new member ID. To shut
someone out for good, stop sharing and share again: that makes a new key and a new code.

## Source of truth

The layout follows the Goaal service template (`relay/src`), with a small router in place
of Express, which does not fit Workers.

| Concern | File |
| --- | --- |
| Routes and their order | `src/routes/path.ts`, `src/routes/routes.ts` |
| The router | `src/routes/router.ts` |
| Middleware chains | `src/routes/middleware/index.ts` |
| Body checks | `src/routes/middleware/body/*` |
| Rate limits, proof, host token, socket checks | `src/routes/middleware/header/*` |
| One action per route | `src/routes/service/*` |
| Settings from `wrangler.jsonc` vars | `src/constants/config.ts` |
| Protocol values (ID, proof, subprotocol) | `src/constants/index.ts` |
| Share rooms and sockets | `src/models/room/shareRoom.ts` |
| Create limit per address | `src/models/room/createLimiter.ts` |
| Encrypted goals in R2 | `src/models/goals/goalStore.ts` |
| Reply envelope | `src/helpers/@response.ts` |
| Proofs and host tokens | `src/helpers/@crypto.ts` |
| Types | `src/types/_interface.ts`, `src/types/_enums.ts` |

## Limits

| Limit | Value | How |
| --- | --- | --- |
| Request body | 30 MB (`MAX_BODY_MB`) | `Content-Length` and a counted read. |
| Requests per address | 600 per 5 minutes | Workers Rate Limiting binding `REQUEST_LIMITER`: 120 per 60 s per address (the binding counts per 10 or 60 s). The address is the key only; it is not stored or logged. Counts are per Cloudflare location and approximate. |
| New shares per address | 30 per hour (`CREATE_LIMIT_PER_HOUR`) | `CreateLimiter` Durable Object named by SHA-256 of the address. It keeps only the times of recent creates and deletes them an hour later. |
| Members per share | 100 (`MAX_MEMBERS`) | Checked by the room. |
| Online | read or socket in the last 30 s (`ONLINE_SECONDS`) | Open sockets count as online. |
| Inactive shares | deleted after 90 days (`INACTIVE_DAYS`) | A Durable Object alarm per room. Replaces `POST /v2/share/sweep`, which this Worker does not have. |

## Storage

- Room storage (SQLite-backed Durable Object): `share` (the record), `member:<id>` (`joinedAt` and the encrypted `name`, if any),
  `removed:<id>`.
- R2 bucket `goaal-shared-goals` (binding `GOALS`): `shares/<shareId>/<version>-<uuid>.json`.
- An update writes the new object first, then makes it current in the room (a storage
  transaction that also checks `baseVersion`), then deletes the old object. A refused save
  deletes its own upload. Stop and the inactivity alarm delete the room's storage and every
  object under `shares/<shareId>/`.

## Logs

One JSON line per request: `{ route, status, ms }`. The route is a name such as
`share/read`, never the path, so share IDs stay out too. No addresses, headers, member IDs,
proofs or tokens. Workers Logs invocation logs are off in `wrangler.jsonc`, because they
record request details. `test/relay.test.ts` ("logs") checks this.

## Run locally

```bash
cd relay/worker
npm install
npm run dev            # wrangler dev on http://localhost:8787 (local R2, Durable Objects and rate limits)
goaal share relay http://localhost:8787
```

`wrangler dev` runs fully on this computer; it needs no Cloudflare login.

## Tests

```bash
cd relay/worker
npm run typecheck
npm test               # Vitest in the Workers runtime (@cloudflare/vitest-plugin)
npm run test:goaal     # Goaal's sharing flow against wrangler dev: two apps, live over sockets
```

`npm test` covers every route, the proof (a wrong key and an unknown share look the same),
room isolation, version broadcast, presence, hibernation, removal, stop and cleanup, the R2
version swap, the limits and the logs. It uses smaller limits (see `vitest.config.ts`).

`npm run test:goaal` starts `wrangler dev` and runs
`cli/tests/server/cloudflare-relay.test.ts` from the Goaal root (it is skipped in
`npm run test:server` unless `GOAAL_WORKER_E2E=1`). Polling is set to 10 minutes there, so
Ben's app can only get Ada's change from a socket message.

## Deploy

Live at `https://relay.goaal.app`, deployed by Cloudflare Workers Builds from `main` (root
directory `relay/worker`). It is Goaal's default relay since 1.3.1. To deploy it by hand (needs a Cloudflare account; check the current plan limits for
Workers, SQLite-backed Durable Objects and R2):

1. `cd relay/worker && npm install`
2. `npx wrangler login`
3. `npx wrangler r2 bucket create goaal-shared-goals`
4. Check `namespace_id` under `ratelimits` in `wrangler.jsonc` is unique in your account.
5. `npx wrangler deploy` and note the `https://goaal-relay.<account>.workers.dev` address
   (or add a custom domain in the dashboard).
6. Check it: `curl https://<address>/v2/status` shows `"sockets": true`. Then run
   Goaal's tests against it: `GOAAL_TEST_RELAY_URL=https://<address> npm run test:server`.
7. Set `DEFAULT_RELAY_URL` in `cli/server/share-sync.ts` to that address and release Goaal.
   Share codes for the default relay leave the address out, so pick the final address
   (custom domain) before this step.
8. Retire the Cloud Run relay once no shares use it. Existing shares keep the relay they were
   made on, so wait until people have re-shared (or until the 90-day inactivity window has
   passed), then:
   - `gcloud run services delete goaal-relay --region <region>`
   - delete the Cloud Scheduler sweep job, if any
   - delete the Firestore collection `goaal_shares` and the Cloud Storage bucket
   - remove `relay/src` and its files, and move this folder up.

## Change rules

- Keep the protocol the same as Goaal's client (`cli/server/share-sync.ts`) and the other
  relays (`relay/src`, `cli/server/relay.ts`).
- Checks go in middleware and put clean values in `c.locals`. A service only performs the
  action with `c.locals`.
- A new route needs a path in `path.ts`, a chain in `middleware/index.ts`, a service file
  and a line in `routes.ts`.
- Keep the Durable Object classes exported from `src/index.ts`, and keep their names: the
  migrations in `wrangler.jsonc` refer to them.
- The room is the only place that changes a share record. The Worker writes and deletes R2
  objects; the room decides which one is current.
- Never log addresses, headers, share IDs, member IDs, proofs, tokens or payloads.
