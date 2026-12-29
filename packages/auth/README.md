# Goaal Auth (`packages/auth`)

Cloudflare Worker for optional Goaal sign-in. It supports **Firebase Auth** (Google, email & password, email confirmation, password reset) and **any standard OpenID Connect provider** (configured by issuer URL, client ID and client secret).

After sign-in, `packages/auth` issues Goaal's own ES256 JWT access tokens with Goaal's user ID (`usr_...`) and publishes its public keys at `/.well-known/jwks.json`. `packages/server` only verifies Goaal's tokens via JWKS (`GOAAL_AUTH_ISSUER`, `GOAAL_AUTH_AUDIENCE`, `GOAAL_AUTH_KEYS_URL`), so it never depends on Firebase or any specific identity provider.

## Structure

Follows the same layout as `packages/relay`:

- `src/constants/` — environment config and validation patterns
- `src/errors/` — fallback error handler (logs only error names)
- `src/helpers/` — crypto, ES256/RS256 Web Crypto JWT helpers, logging, response envelope
- `src/models/account/` — `AuthStore` Durable Object (Goaal user IDs, linked providers, signing keys, refresh tokens, OIDC state, CLI sessions & grants)
- `src/models/providers/` — `firebase.ts` (the only file that knows about Firebase) and `oidc.ts` (generic OpenID Connect)
- `src/routes/` — lightweight Workers router, middleware (`header/`, `body/`), and route services
- `src/types/` — shared enums and interfaces
- `test/` — Vitest + `@cloudflare/vitest-plugin` test suite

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
```
