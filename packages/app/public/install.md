# Install Goaal for someone

Goaal is a goal planner that runs on the person's own computer. These steps are for an AI
assistant that can run commands there. If you can't, send the person to https://goaal.app,
where they can install it themselves.

1. Check that Node.js 22.13 or newer is there: `node --version`. If not, ask the person before you install it, from
   https://nodejs.org.
2. Install Goaal. This also installs its server, with npm.
   - macOS or Linux: `curl -fsSL https://goaal.app/install.sh | sh`
   - Windows (PowerShell): `irm https://goaal.app/install.ps1 | iex`
3. Connect only yourself.
   - Claude: `goaal connect claude`
   - Cursor: `goaal connect cursor`
   - Codex: `goaal connect codex`
   - Any other assistant: `goaal connect --print` shows the settings to add.
4. Open it: `goaal start`

If `goaal` isn't found yet, use `~/.local/bin/goaal` on macOS or Linux, or open a new PowerShell
window on Windows. If npm can't install the server, the installer says what to run.

Then tell the person, in plain words:

- Goaal is open in their browser, and their goals stay on their computer.
- You can now read and change the goals they keep in Goaal.
- Whether you need a restart before you can use Goaal, and how to do it.

Finish by asking what goal they want to plan first.
