# Development

## Set up from source

In the project folder:

```sh
npm ci
npm run build
npm link --ignore-scripts
goaal
```

`npm run build` builds the web app into `dist/` and compiles the Node code into
`build/`, which is what the linked `goaal` command runs. Rebuild after changing code
in `bin/`, `server/`, or `src/`.

`npm start` and `npm run cli -- <command>` run the TypeScript source directly
(Node 24 strips the types), so they need no rebuild. A source checkout keeps its goals in `data/` instead of `~/.goaal/`.

To use the MCP server from a source checkout, run Node 24 directly on the source with
absolute paths. stdio is reserved for JSON-RPC, so avoid wrappers such as `npm run`
that print output:

```json
{
  "mcpServers": {
    "goaal": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/Goaal/server/mcp.ts"],
      "env": { "GOAAL_DATA_DIR": "/absolute/path/to/Goaal/data" }
    }
  }
}
```

## Tests

```sh
npm ci
npm run test:server
```

For the optional browser app and the full checks:

```sh
npx playwright install chromium
npm run check
```

`check` type-checks the code (`npm run typecheck`), runs server tests, builds the app,
then runs browser tests. On Linux, use
`npx playwright install --with-deps chromium` to install system dependencies too.
Browser tests use their own server on port 4175 and `.test-data/`; server tests use
temporary folders. Your live `data/` workspace is not used.

The GitHub [CI workflow](../.github/workflows/ci.yml) runs these checks for pull requests
and pushes to `main`, using [checkout](https://github.com/actions/checkout) and
[setup-node](https://github.com/actions/setup-node).

| Folder | Contents |
| --- | --- |
| `src/` | Browser app. `src/app/` holds its state and logic (store, sync, agent API, PWA, sharing, local connection), `src/components/` its Vue components, `src/styles/` its CSS, and the top level the modules shared with the server (templates, notes, attachments, sync). `src/types.ts` holds the shared data types. |
| `server/` | File storage, CLI/MCP operations, pairing, and the local HTTP server. |
| `bin/` | Terminal commands. |
| `protocol/` | Task chat protocol, JSON schema, and example, shipped with every install. |
| `public/` | Icons, theme script, install scripts, and third-party notices. |
| `scripts/` | Binary, `.mcpb`, icon, and schema builders, and the binary smoke test. |
| `tests/` | `tests/server/` Node tests, `tests/e2e/` Playwright browser tests. |
| `relay/` | Hosted share relay service (separate package). |

Build output (`dist/`, `build/`, `release/`) and your source-checkout goals (`data/`)
are not committed.

Regenerate app icons with `node scripts/generate-icons.mjs`.

## TypeScript

Goaal is written in TypeScript with `strict` on. Node 24 runs the `.ts` files directly
by stripping types, so use only erasable syntax: no `enum`, `namespace`, or constructor
parameter properties, and `import type` for type-only imports. Relative imports keep
their `.ts` extension; `tsc -p tsconfig.build.json` rewrites them to `.js` in `build/`.
Avoid `any` and `@ts-ignore`: parse untrusted JSON as `unknown` and narrow it.

The web app is Vue 3 with [PrimeVue 4](https://primevue.org/) (Aura theme with an
indigo primary and neutral surfaces, in `src/app/preset.ts`) and Tailwind for layout.
Stay on PrimeVue 4: it is MIT-licensed, while PrimeVue 5 moved to a commercial
license that shows a notice without a key. Components read state from
`src/app/store.ts` and change it only through its actions. Never bind user text
with `v-html`: only sanitized Markdown (`renderMarkdown`) and highlighted code
(`highlightCode`) may use it. `npm run typecheck` runs `vue-tsc` for the server and
CLI (`tsconfig.json`) and for the web app (`tsconfig.app.json`).

## Developing the web preview

Use `npm run dev` for live updates while editing the interface. After editing,
run `npm run build` to update the preview served by `goaal`. For server changes,
restart with `goaal stop` followed by `goaal`.

The web preview can also be installed through **More (⋯) → Get the app** or your
browser's install option. It works offline after its first online visit.
Development mode does not use a service worker. A static copy of `dist/` alone
does not provide the file-saving API.

## Package and publish

Build an installable package from the source repository:

```sh
npm pack
npm install --global ./goaal-<version>.tgz
goaal
```

`npm pack` builds and includes the web preview, CLI, MCP server, and shared logic.
It excludes saved goals. Users need Node.js installed, but do not need build tools
or the source repository.

To publish a release, bump the version and publish. `prepack` builds the web app
and `prepublishOnly` runs the server tests first:

```sh
npm version patch
npm publish
```

## Single-file binary and releases

Most users install the `goaal` binary, which needs no Node.js. It is built with
[Bun](https://bun.sh) (`bun build --compile`) and embeds the web app:

```sh
npm run build:binary                            # this computer's platform, in release/
node scripts/build-binary.mjs --all             # every platform (macOS ones only on a Mac)
node scripts/smoke-binary.mjs release/goaal-darwin-arm64
npm run build:mcpb                              # release/goaal.mcpb for Claude Desktop
```

On first run the binary unpacks its web app to a per-build cache folder and points
`GOAAL_BINARY_ROOT` at it; `goaal start` relaunches the binary itself for the
background app. macOS binaries are re-signed after building because Bun's output
fails the linker's signature; set `GOAAL_CODESIGN_IDENTITY` to sign with a Developer ID.

To release, set the version in `package.json`, commit, and push a matching tag:

```sh
npm version patch
git push --follow-tags
```

`.github/workflows/release.yml` builds every binary and the `.mcpb`, smoke-tests the
binaries and both installers on Linux, macOS, and Windows, then publishes a GitHub
Release with `SHA256SUMS`. `.github/workflows/site.yml` deploys the hosted web app to
Cloudflare Pages at goaal.app (setup steps are at the top of that file). The install scripts
live in `public/`, so they are served by the hosted site too.

## Share relay service

`relay/` is the hosted share relay, a separate TypeScript service with its own
`package.json`; it is not part of the npm package. See [relay/README.md](../relay/README.md)
to run, test, and deploy it.
