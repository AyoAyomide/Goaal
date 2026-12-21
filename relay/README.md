## About

> **Being replaced.** The Cloudflare relay in [`worker/`](worker/README.md) speaks the same
> protocol and adds live updates over WebSockets, a proof of key on every call, and member
> removal. It is live at `https://relay.goaal.app` and is Goaal's default since 1.3.1. Keep this
> service running until no shares use it; then retire it (see "Deploy" in `worker/README.md`).

Relay for Goaal shared goals, built from the TypeScript Express micro-service
template. Each Goaal app encrypts a shared goal before sending it; the key is in the
share code (`GOAAL-…`; in older share links, after `#`) and never reaches this service. The relay stores that ciphertext,
hands the newest version to everyone in the share, counts who joined and who is online
for the host, and deletes everything when the host stops sharing.

Routes are mounted under `/v2`, use only GET and POST, and answer with the `Echo`
envelope.

## Service provided

| Route | Body | Response data | Notes |
| --- | --- | --- | --- |
| `GET /v2/status` | none | `message`, `status`, `environment`, `timestamp`, `uptimeSeconds` | Health check. |
| `GET /v2/s/:shareId` | none | plain text | Where an old share link opened in a browser lands. Explains how to join. |
| `POST /v2/share/create` | `shareId`, `memberId`, `payload: { iv, data }` | `shareId`, `hostToken`, `version` | `409` if the ID is taken. `hostToken` is returned once and stored only as a SHA-256 hash. At most `CREATE_LIMIT_PER_HOUR` per address. |
| `POST /v2/share/read` | `shareId`, `memberId`, `knownVersion` | `version`, `payload` or `null` | Joins the share on first read. `payload` is `null` when the caller already has `version`. `403` when the share is full, `404` once sharing stopped. |
| `POST /v2/share/update` | `shareId`, `memberId`, `baseVersion`, `payload` | `version` | Compare-and-swap: `409` with the current `version` if someone saved first. Only the host or a joined member may save. |
| `POST /v2/share/members` | `shareId`; header `x-host-token` | `joined`, `online` | Host only. The host is not counted. Online means read in the last `SHARE_ONLINE_SECONDS`. |
| `POST /v2/share/stop` | `shareId`; header `x-host-token` | `stopped` | Host only. Deletes the share and its payloads. |
| `POST /v2/share/leave` | `shareId`, `memberId` | `left` | Removes one member. |
| `POST /v2/share/sweep` | none; header `Authorization: Bearer <SWEEP_TOKEN>` | `removed`, `more` | Deletes shares nobody opened for `SHARE_INACTIVE_DAYS`. Off unless `SWEEP_TOKEN` is set. Call it from a scheduler. |

IDs and payload parts are base64url. Errors use the envelope with `success: false`.

## Service consumed

| Request | Body | Response data | Notes |
| --- | --- | --- | --- |
| Firestore `goaal_shares/{shareId}` | share record | share record | Version, host token hash, host member ID, members with join and last-seen times, payload object name. Only with `SHARE_STORE=firebase`. |
| Cloud Storage `shares/{shareId}/{version}-{uuid}.json` | encrypted payload | encrypted payload | A goal can be far larger than a 1 MB Firestore document. A new object is written, then made current in a Firestore transaction; the losing or replaced object is deleted. |

## Source of truth

| Concern | File |
| --- | --- |
| App bootstrap, security middleware, rate limit, body limit, `/v2` mount | `src/index.ts` |
| Environment reads and validation | `src/constants/config.ts` |
| Route paths and registration | `src/routes/path.ts`, `src/routes/routes.ts` |
| Middleware chains | `src/routes/middleware/index.ts` |
| Request validation rules | `src/routes/middleware/body/shareRules.ts` |
| Host token hashing and checks | `src/routes/middleware/header/hostToken.ts` |
| Endpoint services | `src/routes/service/` |
| Share store interface | `src/types/_interface.ts` |
| Store selection | `src/models/share/shareStore.ts` |
| Firestore and Storage paths | `src/models/config/firepath.ts` |

## Environment notes

- `.env.sample` is the source of truth for keys.
- `SHARE_STORE=memory` keeps shares in the process: for local runs and tests only.
  Use `firebase` in production, with `FIREBASE_STORAGE_BUCKET` set.
- On Cloud Run leave `PROJECT_SA` empty so the service uses its own identity.
- `MAX_BODY_MB` must stay at or below 32 on Cloud Run. Goaal refuses to share goals
  over 30 MB including images.

## Run locally

```bash
npm install
cp .env.sample .env
npm run dev
```

The relay is then at `http://localhost:8000`. Point Goaal at it with
`goaal share relay http://localhost:8000`.

## Tests

```bash
npm run test-unit
npm run test-int
npm run test-emulator   # Firestore and Storage emulators; needs the Firebase CLI and Java
```

Goaal's own sharing tests can run against a running relay:

```bash
GOAAL_TEST_RELAY_URL=http://localhost:8000 node --test cli/tests/server/sharing.test.ts
```

## Deploy to Cloud Run

1. In a Google Cloud project with Firestore (Native mode) and a Cloud Storage bucket:

   ```bash
   gcloud run deploy goaal-relay --source relay --region us-central1 \
     --allow-unauthenticated --max-instances 5 \
     --set-env-vars NODE_ENV=production,SHARE_STORE=firebase,FIREBASE_STORAGE_BUCKET=<bucket>
   ```

2. Give the service's identity `roles/datastore.user` on the project and
   `roles/storage.objectAdmin` on the bucket.
3. Optional cleanup: set `SWEEP_TOKEN` and add a daily Cloud Scheduler job that sends
   `POST /v2/share/sweep` with `Authorization: Bearer <SWEEP_TOKEN>`.
4. Put the service's `https://` address in `DEFAULT_RELAY_URL` in
   `server/share-sync.js` so new Goaal shares use it without asking.

## Change rules

- Keep Goaal's client (`server/share-sync.js`) and Goaal's built-in relay
  (`server/relay.js`) on the same protocol as this service. Goaal's sharing tests cover
  all three.
- Add paths in `src/routes/path.ts`, register in `src/routes/routes.ts`, one service
  class per endpoint.
- Validation goes in middleware under `src/routes/middleware/`, not in services.
- Services use `shareStore()`, never Firestore or Storage directly.
- Never log payloads, host tokens, or member IDs.
