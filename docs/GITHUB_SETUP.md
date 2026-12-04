# First GitHub publication

The project is prepared locally. Creating a public GitHub repository and pushing
it are separate steps. There is no automatic deployment or npm publication.

1. Review the MIT license and copyright notice in `LICENSE`.
2. Run `npm ci`, `npx playwright install chromium`, and `npm run check`.
3. Run `git status --short --untracked-files=all`. Saved goals, `.env` files,
   local settings, and builds should not appear. Review any new files and exports.
4. Stage and review the first commit:

   ```sh
   git add .
   git diff --cached --stat
   git diff --cached
   git commit -m "Initial open-source release"
   ```

5. Create an empty repository on GitHub. Choose the account, name, and visibility;
   do not generate a second README or license there.
6. Copy its repository URL and run:

   ```sh
   git remote add origin <repository-url>
   git push -u origin main
   ```

After publication:

- Enable private vulnerability reporting in the repository's security settings.
- Protect `main` with pull requests and the passing `check` CI job.
- Enable dependency alerts and review Dependabot pull requests.
- Add the real repository URL to `package.json` if desired.

`private: true` in `package.json` prevents accidental npm publication; it does not
make the source repository private. GitHub Pages alone cannot host the workspace
storage API. Do not publish a live workspace as a demo; use sample goals instead.
