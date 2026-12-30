# Releasing Goaal

One version number is used everywhere: `package.json` and `Cargo.toml`.
A version with a dash, such as `2.1.0-beta.1`, is a beta. The installers skip betas unless someone asks for one.

## Before a release

1. Set the version in both files, then run `cargo check` and `npm install` so that the lock files follow.
2. Move the notes in `CHANGELOG.md` from **Unreleased** to the new version.
3. Run `npm run check`.
4. Run the **Release** workflow by hand on GitHub. It builds and tests every program, and publishes nothing.
   GitHub sometimes has no free Mac for the last steps. Then run it again with `programs_from`, the ID of a run that built the same code.

## Release

1. Push a tag with the same version, such as `v2.1.0`. The workflow builds and tests everything. Then it publishes the server
   on npm as `goaal-server`, and after that the GitHub release.

The programs need the server of their own version, so npm comes first. The program itself is not on npm any more:
`goaal-cli` stays at 1.5.0.

### Once, before the first release with the server

npm can only trust this workflow for a package that exists. So publish the first version by hand, from a clean checkout:

1. Run `npm ci && npm run build:web && npm run build:notices && npm run build:server -- --pack`.
2. Run `npm login`, then `npm publish ./build/goaal-server-<version>.tgz --access public`. For a beta, add `--tag beta`.
3. On npmjs.com, open the settings of `goaal-server`. Under **Trusted publisher**, choose GitHub Actions, the repository
   `AyoAyomide/Goaal` and the workflow `release.yml`.

## The app and the server online

Cloudflare deploys the app (goaal.app), the server and the relay from `main`, all in the same way: the root directory is
`packages/app`, `packages/server` or `packages/relay`, there is no build command, and the deploy command is `npx wrangler deploy`.
The settings are in the `wrangler.jsonc` of each folder.

The Workers are only at their own domains, never at a `workers.dev` address. Each `wrangler.jsonc` has `workers_dev` and
`preview_urls` set to `false`, and a test checks that. A switch in Cloudflare's dashboard is not enough: the next deploy
follows the file. Add the domain in the dashboard, under **Settings > Domains & Routes**.

The server uses the relay through a binding. So in a new Cloudflare account, put the relay online first.

The app's own settings are in [`packages/app/.env.goaal`](../packages/app/.env.goaal), such as the address of the server
where visitors can start online, and of the website.

To host the site yourself, copy [`packages/app/.env.example`](../packages/app/.env.example) to `packages/app/.env`, set
`GOAAL_CLOUD_URL` to the address of your server, and build it. Without that, the site only says how to install
Goaal on a computer. For links to a privacy page and terms, set `GOAAL_WEBSITE_URL` to your own website. The redirects in
`packages/app/_redirects.goaal` are only for goaal.app.

Put the server online first: see [its README](../packages/server/README.md). It must allow the site's address in
`GOAAL_ALLOWED_ORIGINS`. While the site can't reach the server, it doesn't offer to start online.

## The website

The website is [www.goaal.app](https://www.goaal.app): the landing page, templates, agents, install, terms and privacy. Its code is
in `packages/website`, and it goes online apart from the app. It is a Cloudflare Pages project with these settings:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Build command | `npm run build:website` |
| Build output directory | `packages/website/dist` |
| Root directory | leave it empty |
| Custom domain | `www.goaal.app` |

The first time, make this project and give it `www.goaal.app` **before** the app with the redirects goes online. While
`www.goaal.app` still shows the app, the redirects would go round in a circle.

Put the website online before an app that links to a new page. The app sends its old addresses, such as `goaal.app/overview/`, to
the website: see `packages/app/_redirects.goaal`.

`npm run dev -w @goaal/website` opens it on your computer, and `npm run test:website` tests it. To change a page:

1. Change the text in `packages/website/src/pages.ts`.
2. Put the new English text and its translation in each file of `packages/website/public/brand/lang/`, and take out the old one.
   `packages/website/tests/language.spec.ts` names each text that is missing or not used anymore. `<0>…</0>` and `<1/>` stand for
   links, bold text and icons: keep them all.
3. The picture for shared links is `packages/website/src/social-card.html`. After a change there or in the landing page's board,
   run `npm run build:website`, then `node packages/website/src/social-card.ts`.

Colours, fonts and icons are in `packages/app/public`, because the app uses them too. The website takes a copy when it is built, so
after a change there, put both online. `brand/tokens.css` has the colours: warm paper, green and gold. For green text, and green
behind white text, use `--accent-fill` or `--accent-primary`. The logo's own green is too light for that.

## Go back to an older version

Goaal 2.0 saves goals in the same format as 1.5. To go back, stop Goaal and install the older version over it:

```bash
goaal stop
curl -fsSL https://goaal.app/install.sh | GOAAL_VERSION=1.5.0 sh
```

Goals, chats and files stay. Goaal also copies them once a day to the `backups` folder in the data folder.
