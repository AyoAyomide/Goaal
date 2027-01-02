# Goaal Auth (`packages/auth`)

Optional sign-in service for Goaal supporting **Email + Password** (via SMTP) and **Sign in with Google** (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`). Runs the same code either **self-hosted on Node.js** (SQLite, single bundled file) or **deployed on Cloudflare Workers** (Durable Object).

| Method | Required settings |
|---|---|
| Email & password | `SMTP_HOST`, `SMTP_FROM` (plus `SMTP_USER` & `SMTP_PASS` if your mail server requires auth) |
| Sign in with Google | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (a Web client in Google Cloud Console, with `<APP_URL>/auth/google` as redirect URI). It needs both |

Enable either one or both. After sign-in, `packages/auth` issues Goaal's own ES256 JWT access tokens (`usr_...`) and publishes its public keys at `/.well-known/jwks.json`. `packages/server` verifies those tokens via JWKS (`GOAAL_AUTH_ISSUER`, `GOAAL_AUTH_AUDIENCE`, `GOAAL_AUTH_KEYS_URL`).

## Self-hosting on Node.js

Requires Node.js 22.13 or newer. No Cloudflare account or external auth vendor needed.

```bash
cd packages/auth
npm ci
cp .env.example .env     # fill in core URLs + SMTP_* and/or GOOGLE_*
npm start                # http://127.0.0.1:4319, SQLite data in ./data/auth.db
```

- `npm run build` bundles everything into a single file `dist/server.js`. Copy `dist/server.js` next to `.env` on your server and run `node server.js`.
- Put it behind HTTPS (Caddy, nginx, etc.). If the proxy is on another host, set `AUTH_HOST=0.0.0.0`. Set `ADDRESS_HEADER` (e.g. `X-Forwarded-For`) when behind a reverse proxy so rate limits apply per client IP.
- Back up `AUTH_DATA_DIR` while the service is stopped — it contains all accounts and the ES256 signing key.

## Deploying on Cloudflare Workers

Fill in `vars` in `wrangler.jsonc` (`AUTH_ISSUER`, `APP_URL`, `ALLOWED_ORIGINS`, `SERVER_URL`, `SMTP_HOST`, `SMTP_FROM`, `GOOGLE_CLIENT_ID`), set secrets (`npx wrangler secret put SMTP_PASS`, `npx wrangler secret put GOOGLE_CLIENT_SECRET`), and run:

```bash
cd packages/auth
npm run deploy
```

### Password hashing on Workers Free and Paid

| `PASSWORD_HASH` | CPU for each sign-in or sign-up | Use it on |
|---|---|---|
| `scrypt` (default) | about 150 ms | Node.js and Workers Paid |
| `pbkdf2` | about 12 ms (measured on an Apple M1 Max) | Workers Free |

Workers Free allows 10 ms of CPU for each request, and lets a Worker go over it only now and then. So `pbkdf2` is close to the limit: watch the CPU time of your Worker in the Cloudflare dashboard. Google sign-in needs no password hashing.

`pbkdf2` needs `PASSWORD_PEPPER`, a random secret of at least 32 characters:

```bash
openssl rand -base64 32                    # copy the result
npx wrangler secret put PASSWORD_PEPPER    # paste it here
```

Then set `"PASSWORD_HASH": "pbkdf2"` in `wrangler.jsonc`. Without a pepper that is long enough, a Worker turns email sign-in off (`503`), and Node.js does not start.

- Keep a copy of the pepper outside the database. If it is lost or changed, everyone with a `pbkdf2` password must reset it.
- You can change `PASSWORD_HASH` at any time. Each saved hash says how it was made, so old passwords keep working. Keep `PASSWORD_PEPPER` set for as long as there are `pbkdf2` passwords, also with `scrypt`.
- On Workers Free, people whose password was saved with `scrypt` still need the CPU of `scrypt` to sign in, until they reset their password.

## Connecting `packages/server` and `packages/app`

In `packages/server`:

```env
GOAAL_AUTH=openid
GOAAL_AUTH_ISSUER=https://auth.example.com
GOAAL_AUTH_AUDIENCE=goaal
GOAAL_AUTH_KEYS_URL=https://auth.example.com/.well-known/jwks.json
GOAAL_AUTH_URL=https://auth.example.com
```

In `packages/app/.env`:

```env
GOAAL_SIGN_IN_URL=https://auth.example.com
```

The web app and this service must be on the **same site**: `app.example.com` and `auth.example.com` work, and two different domains don't. Otherwise browsers don't send the cookie that keeps people signed in, and they have to sign in again when the access token ends (`ACCESS_TOKEN_SECONDS`).

## Security & Protocol Notes

- **Browser sessions:** The refresh token is only in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, one for each session. No script can read it, and it is never in an answer. The web app keeps the session's ID and the short-lived access token. Refreshing and signing out need the cookie, the ID and an allowed `Origin`. The `goaal` command has no browser, so it gets its refresh token in the answer, and a token of a browser session doesn't work there.
- **Google:** Authorization code flow with PKCE (`S256`), `state` and `nonce`. Google sends the browser back with a code that works once. This service exchanges it with the client secret, so no token of Google reaches the browser.
- **Email confirmation:** `/v1/signup` never signs anyone in and always returns `{ checkEmail: true }` with constant hashing time so accounts cannot be enumerated. Pending sign-ups expire automatically after `CONFIRM_LINK_HOURS`.
- **Unified accounts:** One email address maps to one Goaal account across password and Google. Google automatically joins an existing password account only when Google hosts the mail for that address (Gmail or Google Workspace); otherwise `/v1/signin/google` returns `409` so the user signs in with their password.
- **Passwords:** Hashed with OWASP-recommended `scrypt` (`N=16384, r=8, p=5`), or with `PBKDF2-HMAC-SHA256` (100,000 iterations) over `HMAC-SHA256(PASSWORD_PEPPER, password)`, with bounded concurrency. 100,000 iterations is below what OWASP recommends, so the pepper is what protects a stolen database. For an unknown email, sign-in does the same work with the algorithm in `PASSWORD_HASH`. While accounts have both kinds of hashes, the response time can show which kind an account has. Failed attempts lock out per-email after `MAX_PASSWORD_TRIES`.
- **Refresh tokens:** Single-use HMAC-signed rotating tokens with a short grace window (`REFRESH_GRACE_SECONDS`); reuse outside the grace window terminates the session.
- **SMTP:** Requires TLS or STARTTLS by default (`SMTP_SECURITY=none` is opt-in for local tests only).
- **Account deletion:** Requires a recent sign-in (`RECENT_SIGN_IN_MINUTES`), revokes all sessions/grants immediately, and deletes goals on `SERVER_URL` (retrying hourly via alarm if the server is temporarily unreachable).

## Local development & tests

```bash
cd packages/auth
npm run typecheck
npm test
```

`npm test` runs the full suite on both Cloudflare's Workers runtime (`vitest.config.ts`) and Node.js (`vitest.node.config.ts`).
