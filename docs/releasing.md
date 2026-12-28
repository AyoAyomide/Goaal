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

1. Push a tag with the same version, such as `v2.1.0`. The workflow builds, tests and publishes the GitHub release.

Goaal is not published on npm any more. The last version there is 1.5.0. Each release needed six packages,
and npm blocked the name of the Windows one.

## Go back to an older version

Goaal 2.0 saves goals in the same format as 1.5. To go back, stop Goaal and install the older version over it:

```bash
goaal stop
curl -fsSL https://goaal.app/install.sh | GOAAL_VERSION=1.5.0 sh
```

Goals, chats and files stay. Goaal also copies them once a day to the `backups` folder in the data folder.
