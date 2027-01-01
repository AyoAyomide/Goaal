# Goaal Auth (`packages/auth`)

Cloudflare Worker for optional Goaal sign-in. It supports **Firebase Auth** (Google, email & password, email confirmation, password reset) and **any standard OpenID Connect provider** (configured by issuer URL, client ID and client secret).

After sign-in, `packages/auth` issues Goaal's own ES256 JWT access tokens with Goaal's user ID (`usr_...`) and publishes its public keys at `/.well-known/jwks.json`. `packages/server` only verifies Goaal's tokens via JWKS (`GOAAL_AUTH_ISSUER`, `GOAAL_AUTH_AUDIENCE`, `GOAAL_AUTH_KEYS_URL`), so it never depends on Firebase or any specific identity provider.

## Structure

Follows the same layout as `packages/relay`:

- `src/constants/` — environment config and validation patterns
- `src/errors/` — fallback error handler (logs only error names)
- `src/helpers/` — crypto, ES256/RS256 Web Crypto JWT helpers, small checks (`@rules.ts`), logging, response envelope
- `src/models/account/` — `AuthStore` Durable Object (Goaal user IDs, linked providers, signing keys, sessions, OIDC state, CLI sign-ins). Its alarm removes what ran out
- `src/models/providers/` — `firebase.ts` (the only file that knows about Firebase) and `oidc.ts` (generic OpenID Connect)
- `src/routes/` — lightweight Workers router, and one middleware chain and one service per route
  - `middleware/index.ts` — the chain of each route, in order
  - `middleware/header/`, `provider/`, `body/`, `params/` — check who asks and what they send, and put it in `c.locals`. `validate…` can refuse, `read…` only reads
  - `service/` — only does the action, with `c.locals`. It never reads `c.body`
- `src/types/` — shared enums and interfaces
- `test/` — Vitest + `@cloudflare/vitest-plugin` test suite

## For the web app and the `goaal` command

- **Signing up:** `/v1/signup` signs nobody in. It always answers `{ checkEmail: true }`, also for an address that has an account, so show "Check your email" each time. The owner of the address gets an email to confirm it, or to set a new password when they already have an account.
- **Confirmed emails:** nobody gets access before the service says that their email is confirmed, and Goaal stores nothing about them until then. This holds for OpenID services too: one that never sends `email_verified` can't be used. After `/v1/email/verify/confirm`, the person signs in.
- **A lost email:** `/v1/signin` with the right password answers 403 with a `firebaseIdToken`. Send it to `/v1/email/verify/send` for a new one.
- **OpenID sign-in:** `/v1/oidc/start` and `/v1/account/link` answer with a `browserSecret`. Keep it in this browser, for example in `sessionStorage`, and send it to `/v1/oidc/callback` with `code` and `state`. Without it the sign-in is refused, so nobody can start one and let someone else finish it. To finish a link, also send the access token.
- **Refresh tokens:** each works once. The one before still gives the same answer for a minute (`REFRESH_GRACE_SECONDS`), for a second tab or a lost answer. After that, an old token ends the session.
- **Commands:** before someone approves a command, show what `/v1/cli/lookup` says about it: the name, the rough place and the time. Ask them to approve only a command that they just started.
- **What ends sessions:** 7 days without use (`REFRESH_TOKEN_DAYS`; each refresh gives 7 new days), a new password, and a removed sign-in. A removed sign-in also stops a command that it approved and that has not connected yet.
- **Sign in again:** approving a command and linking a sign-in need a sign-in of the last 10 minutes (`RECENT_SIGN_IN_MINUTES`). Otherwise the answer is a 403 with `signInAgain: true`. Ask for the password, Google or the OpenID service again, check that it is the same person, and repeat the request with the new token. For OpenID, send `again: true` to `/v1/oidc/start`: the service then has to check who it is. It must say in `auth_time` when it did that, or the sign-in does not count as a new one. Most services do. In Microsoft Entra, turn on the optional claim `auth_time`.
- **Wrong passwords:** after 10 (`MAX_PASSWORD_TRIES`), password sign-in for that address waits 15 minutes (`PASSWORD_WAIT_MINUTES`). The answer is a 429 with `retryAfterSeconds`. It is the same for an address without an account. Google and a password reset still work.
- **Emails:** one address gets at most 3 of each kind in an hour (`MAX_EMAILS_PER_HOUR`). The answers for a reset and for signing up do not say so.
- **Google:** with `GOOGLE_CLIENT_ID`, `/v1/status` gives the client ID. The page makes a random `nonce`, gives Google its SHA-256 as hex, and sends the nonce itself with the `idToken`. A token that was made for another browser is refused.
- **Linking:** the email of the sign-in that is linked must be confirmed too.
- **Changing the service:** `AUTH_PROVIDER` says where new accounts start. People from before can still sign in with the other service while it is set up, and then link the new one.
- **Deleting an account:** ask who it is again, whatever they sign in with. A sign-in of more than `RECENT_SIGN_IN_MINUTES` ago gets 403 with `signInAgain`. With a password or Google, also send the new `firebaseIdToken`. Someone with two linked Firebase accounts sends `firebaseIdTokens`. This deletes the Firebase account, then the goals on the server at `SERVER_URL`, then the Goaal account. When the answer of Firebase gets lost, the rest goes on and Firebase is asked again later. When the server does not answer, `goalsDeleted` is false and it is tried again each hour.

After a session ends here, `packages/server` still accepts its last access token until that runs out, at most 15 minutes (`ACCESS_TOKEN_SECONDS`).

## Local development & tests

```bash
cd packages/auth
npm install
npm run typecheck
npm test
```

Copy `.env.example` to `.dev.vars` for `npm run dev`. To test against the Firebase Auth emulator, set `FIREBASE_EMULATOR_HOST=http://127.0.0.1:9099`.

## Connecting `packages/server`

Point `packages/server` at this Worker:

```env
GOAAL_AUTH_ISSUER=https://auth.goaal.app
GOAAL_AUTH_AUDIENCE=goaal
GOAAL_AUTH_KEYS_URL=https://auth.goaal.app/.well-known/jwks.json
GOAAL_AUTH_NAME=goaal
GOAAL_AUTH_URL=https://auth.goaal.app
```

The server finds people's goals by `GOAAL_AUTH_NAME` and the user ID. Without that name it uses the issuer, and then a new address gives everyone an empty Goaal. For a server that ran without a name, set it to the issuer that it had. Never change it after people signed in.
