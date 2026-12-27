# Releasing Goaal

One version number is used everywhere: `package.json`, `Cargo.toml` and `server.json`.
A version with a dash, such as `2.1.0-beta.1`, is a beta. The installers skip betas unless someone asks for one.

## Before a release

1. Set the version in the three files, then run `cargo check` and `npm install` so that the lock files follow. The root `package.json` is never published: `npm run build:npm` makes the npm packages.
2. Move the notes in `CHANGELOG.md` from **Unreleased** to the new version.
3. Run `npm run check`.
4. Run the **Release** workflow by hand on GitHub. It builds and tests every program, and publishes nothing.
   GitHub sometimes has no free Mac for the last steps. Then run it again with `programs_from`, the ID of a run that built the same code.

## Release

1. Push a tag with the same version, such as `v2.1.0`. The workflow builds, tests and publishes the GitHub release.
2. Publish to npm by hand. Download the `packaged` files of that run, and publish the system packages first:

   ```bash
   for system in darwin-arm64 darwin-x64 linux-arm64 linux-x64 win32-x64; do
     npm publish "packages/goaal-cli-$system-2.1.0.tgz" --access public
   done
   npm publish packages/goaal-cli-2.1.0.tgz --access public
   ```

   For a beta, add `--tag beta` to every `npm publish`. Without it, everyone gets the beta.
3. Publish `server.json` to the MCP registry.

## Go back to an older version

Goaal 2.0 saves goals in the same format as 1.5. To go back, stop Goaal and install the older version over it:

```bash
goaal stop
curl -fsSL https://goaal.app/install.sh | GOAAL_VERSION=1.5.0 sh
```

Goals, chats and files stay. Goaal also copies them once a day to the `backups` folder in the data folder.
