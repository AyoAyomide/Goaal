# Agent Operating Guide

This repository is a provider-neutral TypeScript microservice template. Any AI
agent working here should be able to understand the service shape, make scoped
changes, run the right checks, and leave a useful handoff without depending on a
specific AI vendor or IDE.

## Mission

Keep this template easy to adapt for new internal services. Prefer small,
well-tested changes that preserve the existing Express/Vitest conventions and
make it obvious where future service-specific code should go.

## Quick Context

- Runtime: Node.js `24.x`
- Language: TypeScript, CommonJS output
- Server: Express
- Tests: Vitest
- Default base path: `/v2`
- Entry point: `src/index.ts`
- Main route registration: `src/routes/routes.ts`
- Central route paths: `src/routes/path.ts`
- Response wrapper: `src/helpers/@response.ts`
- Logging: `src/helpers/@logger.ts`
- Environment template: `.env.sample`

## First Steps For Any Agent

1. Read this file and `README.md`.
2. Check the working tree before editing:

   ```bash
   git status --short
   ```

3. Inspect the files related to the requested change before making edits.
4. Treat existing uncommitted changes as user-owned unless you made them in the
   current task.
5. Prefer the existing project patterns over introducing a new framework,
   folder layout, or response contract.

## Common Commands

Install dependencies:

```bash
npm install
```

Run locally:

```bash
npm run dev
```

Build:

```bash
npm run build
```

Run tests:

```bash
npm run test-unit
npm run test-int
```

Run all tests in watch mode:

```bash
npm run test
```

## Architecture Rules

- Keep HTTP route paths in `src/routes/path.ts`.
- Only use GET and POST methods (avoids Cloud Run conflicts).
- Route paths should be descriptive of the route's purpose.
- Register routes in `src/routes/routes.ts`.
- Put route handlers in `src/routes/service/` — one class per endpoint file,
  each with a single `async execute()` method.
- Put reusable middleware in `src/routes/middleware/`.
- Put cross-cutting helpers in `src/helpers/`.
- Keep platform/data integrations under `src/lib/` or `src/models/`.
- Use `Echo.Passed` and `Echo.Failed` from `src/helpers/@response.ts` for all
  API responses unless a task explicitly changes the response contract.
- Use the existing logger instead of `console.log`.
- Keep sample routes generic; new service-specific routes should be easy to
  remove, rename, or replace.

## Middleware Conventions

### Folder Structure (Organized by Data Source)

Middleware folders are organized by **where the data comes from**, not by what
the middleware does:

| Folder   | Data source          | Example                     |
|----------|----------------------|-----------------------------|
| `body/`  | `req.body`           | Body parsing, body field validation, hydration keyed by body data |
| `header/`| `req.headers`        | Auth token verification, CORS filtering, header parsing |
| `locals/`| `res.locals`         | Local validation against hydrated state, guard conditions |

**Key rule:** A `hydrateProductMD` middleware that fetches a product using
`req.body.productId` goes in `body/`, not a separate `hydrate/` folder. A
`verifyAuthTokenMD` that reads `req.headers.authorization` goes in `header/`.
The folder always tells you where the source data originates.

### Naming Conventions

Every middleware file ends with `MD` (short for "middleware"):

```
src/routes/middleware/
  body/
    validateTimeBodyMD.ts
    validatePurchaseBodyMD.ts    ← body validation
    hydrateProductMD.ts          ← DB hydration keyed by body data
  header/
    filterCors.ts                ← CORS filtering (filters origin from headers)
    verifyIdTokenMD.ts           ← auth verification (token from header)
```

Group route middleware chains in `middleware/index.ts` and expose them through
the default `routeMD` object. Each chain name ends with `MD`:

```typescript
const timeMD = [filterCors, timeValidateBodyMD];
const shopPurchaseMD = [filterCors, validatePurchaseBodyMD, verifyIdTokenMD, hydrateProductMD, ...];

const routeMD = {
    timeMD,
    shopPurchaseMD,
};

export { timeMD, shopPurchaseMD };
export default routeMD;
```

Route files should import the default object and access chains through
`routeMD.<name>`, which keeps route middleware discoverable from one place.

### Prefix Conventions

By prefix, middleware falls into three types:

| Prefix     | Type                    | Description                     | Examples                    |
|------------|-------------------------|---------------------------------|-----------------------------|
| `hydrate*` | External data hydration | Fetch once and attach to `res.locals` | `hydrateProductMD` |
| `verify*`  | External verification   | Auth, trust boundary, DB/API/provider checks | `verifyIdTokenMD` |
| `validate*`| Local data checks       | No network calls; only inspect request-local state | `validatePurchaseBodyMD` |

Both live in the same folder if they read from the same data source.

### Hydration-First Middleware Flow

Use a hydration-first flow for routes that need external data:

```text
parse -> authenticate -> hydrate once -> validate locally -> execute
```

1. Parse or normalize incoming request values. Decode payloads, extract IDs,
   paths, headers, auth metadata, and body fields, then store normalized values
   in request-local state such as `res.locals`.
2. Authenticate or authorize the caller when required. This can still be a
   `verify*` middleware because it crosses an external trust boundary.
3. Hydrate request data once. Fetch required documents, related records,
   provider metadata, balances, statuses, or config, then attach them to
   `res.locals`.
4. Run local validators. `validate*` middleware must not call databases,
   external APIs, SDKs, or providers; it should only inspect already-hydrated
   request-local state.
5. Execute the service. The service consumes normalized and hydrated values
   from `res.locals` and should not repeat reads already performed by hydration
   middleware unless it is intentionally refreshing state after a write or
   before a critical commit.

Validation middleware must be deterministic and side-effect free. Missing
required hydrated data should return a controlled error. Business-rule failures
can either return an error or route the request to a fallback/manual path,
depending on the system behavior.

### Service-per-File Pattern

Each endpoint gets its own class in its own file with a single `execute()` method:

```typescript
// src/routes/service/myService.ts
import { Request, Response } from "express";
import Echo from "../../helpers/@response";
import { logger } from "../../helpers/@logger";

export default class MyService {
    req: Request;
    res: Response;

    constructor(req: Request, res: Response) {
        this.req = req;
        this.res = res;
    }

    async execute() {
        try {
            // Business logic here
            Echo.Passed(this.res, { result: "ok" });
        } catch (error) {
            logger.error("my: failed", { error } as any);
            Echo.Failed(this.res, error as Error);
        }
    }
}
```

Registration in `routes.ts`:

```typescript
import routeMD from "./middleware";
import MyService from "./service/myService";

route
    .options(routePath.myEndpoint, corsResponse)
    .post(routePath.myEndpoint, routeMD.myRouteMD, (req: Request, res: Response) => {
        return new MyService(req, res).execute();
    });
```

### Validation Belongs in Middleware, Not Services

Request parsing, normalization, and local validation are middleware's job.
Service files should only contain business logic — no validation checks like
`if (!playerId)`.

Create a body validator in `src/routes/middleware/body/`:

```typescript
// src/routes/middleware/body/validateMyBodyMD.ts
import { NextFunction, Request, Response } from "express";
import ObjectValidator from "../../../helpers/@objectValidator";
import Echo from "../../../helpers/@response";

const compareObject = new ObjectValidator({
    fieldName: "required|string|max:100",
});

export default (req: Request, res: Response, next: NextFunction) => {
    compareObject.validate(req.body)
        ? next()
        : Echo.Error(res, compareObject.response);
};
```

Register in `middleware/index.ts`:

```typescript
import validateMyBodyMD from "./body/validateMyBodyMD";

const myRouteMD = [filterCors, validateMyBodyMD];

const routeMD = {
    myRouteMD,
};

export { myRouteMD };
export default routeMD;
```

Then attach to the route in `routes.ts` with `routeMD.myRouteMD`.

**Pitfall:** Putting validation in the service will be flagged in review.
Middleware intercepts bad requests before the service is ever called.

### Hydrate Middleware (External Reads)

Beyond basic body validation, some middleware makes external reads — fetching a
product from Firestore, loading a player's balance, or requesting provider
metadata. Group those reads into a `hydrate*` middleware so later validators and
services reuse the same request-local state.

```typescript
// src/routes/middleware/body/hydrateProductMD.ts
import { NextFunction, Request, Response } from "express";
import Echo from "../../../helpers/@response";

export default async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { productId } = req.body;
        // External read...
        if (!product) {
            return Echo.Error(res, "product not found");
        }
        // Attach to locals so downstream middleware/services do not re-fetch.
        res.locals.product = product;
        next();
    } catch (error) {
        Echo.Failed(res, error as Error);
    }
};
```

**Pitfall:** Duplicating DB/API/provider calls across validators or services.
Hydration middleware performs external reads once, local validators inspect
`res.locals`, and services perform the core action.

### Chain Order Matters

Middleware runs in the order listed in the array. Design the chain so each step
has what it needs:

```typescript
const myRouteMD = [
    filterCors,                         // 1. CORS check
    parseBodyMD,                        // 2. Normalize body values into res.locals
    verifyAuthMD,                       // 3. Authenticate (sets res.locals.uid)
    hydrateResourceMD,                  // 4. Fetch external data once
    validateConditionMD,                // 5. Validate hydrated local state
];

route.post(routePath.myEndpoint, routeMD.myRouteMD, (req, res) => {
    return new MyService(req, res).execute();
});
```

Parsing and shape checks run first (fast, no I/O), then auth sets identity,
then hydration performs the external reads, then validators evaluate the
hydrated local state.

**Important:** When auth middleware is in the chain, all downstream middleware
and the service read `playerId` from `res.locals.uid` — never from `req.body`.
The auth middleware sets `res.locals.uid` by decoding the token. Accepting
`playerId` from `req.body` is a privilege escalation vulnerability.

### Service Consumes from res.locals

Once middleware has verified everything, the service file only does the actual
action — no DB lookups, no balance checks:

```typescript
async execute() {
    const product = this.res.locals.product;   // set by hydrateProductMD
    const balance = this.res.locals.balance;   // set by hydrateBalanceMD

    const reference = crypto.randomUUID();
    // ... perform write operations ...
    Echo.Passed(this.res, { reference });
}
```

## Coding Standards

- Keep TypeScript strict-compatible.
- Use descriptive names over broad abstractions.
- Avoid hidden side effects in helpers.
- Validate request input before service logic.
- Keep errors centralized where possible and preserve the response envelope:

  ```json
  {
    "code": 200,
    "data": {},
    "success": true
  }
  ```

- Do not commit real secrets. `.env.sample` must stay safe for source control.
- Avoid changing generated files such as `dist/` and `coverage/` unless the user
  explicitly asks for generated output.

## Adding A Route

When adding an endpoint, decide on the purpose and use semantic paths:

- Method: GET (retrieve) or POST (create/action) only
- Path: Descriptive (e.g., `/user/info`, `/user/create`)

Then update these pieces together:

1. Read `src/routes/path.ts` to check if endpoint already exists — don't override existing routes.
2. Add the path to `src/routes/path.ts`.
3. Add the service class under `src/routes/service/`.
   - One class per endpoint, single `execute()` method.
   - Include dummy data so downstream services can easily replace it.
4. Register the route in `src/routes/routes.ts`.
   - Include `.options(routePath.x, corsResponse)` for CORS preflight.
5. Add middleware only if explicitly needed.
6. Add or update unit tests for service behavior.
7. Add or update integration tests for the route contract.

**Middleware should be added when:**
- User explicitly requests it
- There's a clear validation need that affects multiple routes

**Middleware should NOT be added:**
- Preemptively "just in case" — creates dead code

When asked to create multiple endpoints:
- Check if endpoints already exist before creating.
- If independent, can create concurrently.
- If dependent, create sequentially.

If endpoint already exists:
- Alert the user and ask for direction:
  - Skip (don't override)
  - Modify existing service
  - Use different path

## Firestore Data Layer

When the template's `firebase-admin` and FirePath data layer are used:

### Path Definition

Define all Firestore paths in `src/models/config/firepath.ts` FIRST, before
writing queries. Use static readonly strings and collection/doc accessors.

### Data Layer Architecture

Two layers:

**Generic layer** (already in template):
- `src/models/get/obtain.ts` — `Obtain.byDocPath(docRef)` for single-doc reads
- `src/models/set/deposit.ts` — `Deposit.setDoc()`, `Deposit.updateDoc()` for writes
- `src/models/config/firepath.ts` — central path definitions

**Domain layer** (create per domain):
- `src/models/get/<Domain>Obtain.ts` — domain-specific queries
- `src/models/set/<Domain>Deposit.ts` — domain-specific writes (grants, seeds, batch)

Service files must never import FirePath or Firestore directly — import from
domain models only.

### Entitlement / Ownership Pattern (Sub-collection per Entity)

For entity-owned items (player entitlements, user preferences), use a
sub-collection under the entity doc:

```
/user_progress/{userId}/entitlements/{productId}
```

Each entitlement is its own document keyed by productId, with a `count` field
that increments on each purchase. This avoids:
- Array scans for ownership checks
- Document size limits from growing arrays
- Race conditions on array operations

Check ownership by doc existence. List entitlements by querying the
sub-collection. Use `FieldValue.increment(1)` for atomic count increases.

### Seed Endpoints

Provide `POST /v2/<domain>/seed` that writes default data using batch writes
with `{ merge: true }`. Idempotent — safe to call multiple times.

**Seed endpoints must be protected** with a TOTP check using `otplib`:
- Pass a `SEED_OTP_SECRET` env var (base32-encoded secret)
- Create `verifySeedOTPMD` middleware that reads `x-seed-otp` header
- Verify using `otplib.verify({ token: otp, secret: SEED_OTP_SECRET })`
- Generate a secret with: `node -e "const o=require('otplib');console.log(o.generateSecret())"`

## Environment Changes

When introducing a new environment variable:

Environment variables must be read only in `src/constants/config.ts`. All other
source files must use `ServiceConfig`. When adding a new env var, add it to
`ServiceConfig`, update `validateConfig()` if it is required at startup, and add
a safe placeholder to `.env.sample`. Do not add env tables to README.md.

Avoid adding production secrets or company-specific values.

## Testing Expectations

- For helper or middleware changes, run:

  ```bash
  npm run test-unit
  ```

- For route behavior changes, run:

  ```bash
  npm run test-int
  ```

- For broad changes touching bootstrap, routing, or shared helpers, run:

  ```bash
  npm run build
  npm run test-unit
  npm run test-int
  ```

If a command cannot be run, note the reason in the handoff.

### Route Stack Indexes in Integration Tests

For routes with middleware, the Express route stack has entries in order:
- `stack[0]` = filterCors middleware (when grouped)
- `stack[1]` = validation middleware (when present)
- `stack[n]` = actual service handler (last in the chain)

For routes WITHOUT middleware, `stack[0]` is the handler.

When running middleware chain in integration tests, **skip the CORS middleware**
(`stack[0]`). The `cors` library crashes in test environments because it
accesses `req.headers.origin` which is undefined. Start the chain from `stack[1]`.

**Pitfall:** Adding new middleware to the chain shifts all subsequent stack
indices. Always recalculate indices after modifying the middleware chain.

## Security And Reliability

- Preserve `helmet`, request IDs, rate limiting, CORS filtering, and centralized
  error handling unless the task explicitly changes them.
- Keep authentication/authorization examples generic.
- Do not hard-code company roles, domains, project IDs, tokens, or cloud
  resources into template code.
- Prefer explicit allowlists for CORS and bypass behavior.
- Log useful context, but never log secrets, authorization tokens, or private
  payloads.
- Accept identity from auth middleware (`res.locals.uid`), not from `req.body`
  — the latter is a privilege escalation vulnerability.

## Agent Handoff Format

End each non-trivial task with:

- What changed
- Files touched
- Checks run and their results
- Any known gaps, assumptions, or follow-up work

Example:

```text
Changed:
- Added POST /v2/example with validation and integration coverage.

Files:
- src/routes/path.ts
- src/routes/routes.ts
- src/routes/service/example.ts
- test/integration/exampleRoute.test.ts

Checks:
- npm run build: passed
- npm run test-int: passed

Notes:
- Kept the route generic so downstream services can rename it.
```

## Common Pitfalls

1. **Putting validation in service files.** Create a body/header middleware
   instead.
2. **Single service file with multiple methods.** Split into one class per
   endpoint, each with a single `execute()` method.
3. **Forgetting `.options()` routes for CORS preflight.** Each route needs an
   OPTIONS handler using `corsResponse` before the GET/POST handler.
4. **Forgetting `vi.clearAllMocks()` in beforeEach.** Mocks persist between
   tests.
5. **Creating a `verify/` folder instead of placing verify middleware in
   `body/` or `header/`.** The folder = where the data comes from, not what
   the middleware does.
6. **Hardcoding collection strings in query logic.** All Firestore paths must
   go through `FirePath`.
7. **Mixing raw Firestore calls with Obtain/Deposit.** Once the template has
   the generic layer, use it exclusively.
8. **Accepting `playerId` from `req.body`.** This is a privilege escalation
   vulnerability. Identity comes from `res.locals.uid` set by auth middleware.
9. **Forgetting the `MD` suffix on middleware filenames.** All middleware files
   must end with `MD` (e.g., `hydrateProductMD.ts`).
10. **Not protecting seed endpoints.** Use TOTP middleware with `otplib`.
11. **Overwriting existing routes in `path.ts`.** Check before adding.
12. **Assuming dist is stale-free.** Always `npm run build` before integration
    tests.

## When Unsure

Make the smallest change that keeps the template reusable. If a decision would
make the project depend on one cloud provider, one AI vendor, or one company
workflow, document the tradeoff or ask before proceeding.

<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
<!-- SPECKIT END -->
