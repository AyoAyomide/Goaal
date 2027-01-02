# Releasing Goaal

One version number is used everywhere: `package.json` and `Cargo.toml`.
A version with a dash, such as `2.1.0-beta.1`, is a beta. The installers skip betas unless someone asks for one.

## Before a release

1. Set the version in both files, then run `cargo check` and `npm install` so that the lock files follow.
2. Move the notes in `CHANGELOG.md` from **Unreleased** to the new version.
3. Run `npm run check`.
4. Run the **Release** workflow by hand on GitHub. It builds and tests the server and the programs for Linux and Windows, and
   publishes nothing.

## Release

GitHub builds for Linux and Windows. The Mac programs are built and tested on our own Mac, because GitHub often has no free
Mac. No workflow publishes anything: that is done from the Mac too, when every program is there.

1. Push a tag with the same version, such as `v2.1.0`. Wait until the **Release** run has passed. Put its `packaged` files in
   `release/`, its `prepared` files in `dist/`, and take the server package from `server`.
2. Build both Mac programs from a clean checkout of the tag. The flags keep the folder names of this Mac out of the programs:

   ```bash
   export MACOSX_DEPLOYMENT_TARGET=12.0 RUSTFLAGS="--remap-path-prefix=$HOME=~"
   for part in aarch64:arm64 x86_64:x64; do
     rustup target add "${part%:*}-apple-darwin"
     cargo build --release --locked --target "${part%:*}-apple-darwin"
     cp "target/${part%:*}-apple-darwin/release/goaal" "release/goaal-darwin-${part#*:}"
   done
   ```

3. Test them with `npm run test:rust`, and each program with `self-check`, `scripts/check-size.ts` and `scripts/smoke-binary.ts`.
   GitHub doesn't test anything on a Mac, so this is the only test of what is different there.
4. Run `chmod +x release/goaal-*` and `node scripts/build-mcpb.ts` for the Claude Desktop file. Then run
   `(cd release && shasum -a 256 goaal-* goaal.mcpb > SHA256SUMS)`. Test how people get it, an update and an uninstall:
   `sh scripts/test-install.sh release ./goaal-server-<version>.tgz`. It doesn't touch the Goaal on this Mac.
   If the installers have a release key, sign the list: `node scripts/sign-release.ts release`. That makes `SHA256SUMS.sig`.
5. Publish the server: `npm publish ./goaal-server-<version>.tgz --access public`. For a beta, add `--tag beta`.
6. When npm gives out that version, make the GitHub release from the tag, with the five programs, `goaal.mcpb`, `SHA256SUMS` and
   `SHA256SUMS.sig`. Without the last one, the installers refuse the release.
   A version with a dash is a pre-release.

The programs need the server of their own version, so npm comes first. The program itself is not on npm any more:
`goaal-cli` stays at 1.5.0.

## The release key

`SHA256SUMS` shows that a download is not damaged. `SHA256SUMS.sig` shows that it is from us. The programs come from GitHub, and
the public key is in the installers on goaal.app. So someone who gets into our GitHub releases alone can't give people another
program. The private key is only on our own Mac, with a passphrase, and never on GitHub.

`RELEASE_KEY` is empty in both installers until the key is made. Until then they check only `SHA256SUMS`. To start signing:

1. Run `node scripts/sign-release.ts new-key`, in a terminal. It asks for a passphrase, writes the private key to
   `~/.goaal-release/key.pem`, and puts the public key in `install.sh` and `install.ps1`. Keep a copy of the key and the
   passphrase in a safe place.
2. Sign the releases that are on GitHub already, **before** the new installers go online. After that the installers refuse
   every release without a signature: the latest one, and older ones that people ask for with `GOAAL_VERSION`.

   ```bash
   mkdir -p signing
   for tag in $(gh release list --limit 100 --json tagName --jq '.[].tagName'); do
     gh release download "$tag" --pattern SHA256SUMS --dir "signing/$tag"
   done
   node scripts/sign-release.ts signing/*
   for folder in signing/*; do gh release upload "$(basename "$folder")" "$folder/SHA256SUMS.sig"; done
   ```

3. Put the new installers online, with the app.

Whoever gets the private key and our GitHub releases can sign programs. Then make a new key: move the old file away, and do
these steps again. If the key is only lost, do the same.

A mirror with the same files works as it is. Someone who builds their own programs signs them with their own key, and people
install them with `GOAAL_DOWNLOAD_URL` and `GOAAL_RELEASE_KEY`. A `file://` folder needs no signature.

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
