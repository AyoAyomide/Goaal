import type { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { AGENTS, configSnippet, connectAgents, disconnectAgents, goaalCommand, resolveAgents } from '../../core/src/local/agent-connect.ts';
import type { ConnectResult } from '../../core/src/local/agent-connect.ts';
import { BINARY_ROOT } from '../../core/src/local/paths.ts';
import { stopPreview } from '../../core/src/local/preview.ts';
import { createWorkspaceRepository } from '../../core/src/models/workspace-repository.ts';

// Must match MARKER in public/install.sh: the installer adds this line, then a PATH line.
const PATH_MARKER = '# Added by the Goaal installer';
const PROFILES = ['.zshrc', '.bashrc', '.bash_profile', '.profile', join('.config', 'fish', 'config.fish')];

function report(results: ConnectResult[]) {
  for (const result of results) {
    const label = { connected: 'connected', removed: 'removed', 'not-found': 'not installed, skipped', skipped: 'nothing to remove' }[result.status];
    console.log(`${result.agent}: ${label}${result.where ? ` (${result.where})` : ''}${result.note ? `. ${result.note}` : ''}`);
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim()); }
  finally { prompt.close(); }
}

// Removes the two lines install.sh added to shell profiles.
async function removePathLines(home: string): Promise<string[]> {
  const changed: string[] = [];
  for (const name of PROFILES) {
    const file = join(home, name);
    let text: string;
    try { text = await readFile(file, 'utf8'); } catch { continue; }
    const lines = text.split('\n');
    const index = lines.findIndex(line => line.trim() === PATH_MARKER);
    if (index < 0) continue;
    lines.splice(index, 2);
    if (index > 0 && lines[index - 1] === '' && (lines[index] === undefined || lines[index] === '')) lines.splice(index - 1, 1);
    await writeFile(file, lines.join('\n'));
    changed.push(file);
  }
  return changed;
}

// Windows keeps PATH in the registry; install.ps1 added the binary's folder to the user PATH.
function removeWindowsPath(folder: string): boolean {
  const script = `$p=[Environment]::GetEnvironmentVariable('Path','User'); $n=(($p -split ';') | Where-Object { $_ -and $_ -ne $env:GOAAL_FOLDER }) -join ';'; if ($n -ne $p) { [Environment]::SetEnvironmentVariable('Path',$n,'User'); 'changed' }`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, GOAAL_FOLDER: folder }, encoding: 'utf8', windowsHide: true });
  return result.stdout.includes('changed');
}

// The unpacked web app lives in <cache>/app-<build>; remove those, then the folder if empty.
async function removeUnpackedApp(): Promise<string | null> {
  if (!BINARY_ROOT || !basename(BINARY_ROOT).startsWith('app-')) return null;
  const cache = dirname(BINARY_ROOT);
  for (const entry of await readdir(cache).catch(() => [] as string[])) {
    if (entry.startsWith('app-')) await rm(join(cache, entry), { recursive: true, force: true });
  }
  await rmdir(cache).catch(() => {});
  return cache;
}

// A running .exe cannot delete itself on Windows: move it aside and let a short-lived
// cmd.exe delete it once this process has exited.
async function removeBinary(file: string): Promise<void> {
  if (process.platform !== 'win32') { await unlink(file); return; }
  const aside = `${file}.${process.pid}.old`;
  await rename(file, aside);
  spawn('cmd.exe', ['/d', '/c', `ping -n 3 127.0.0.1 >nul & del /f /q "${aside}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  await rmdir(dirname(file)).catch(() => {});
}

export function registerInstallCommands(program: Command) {
  const dataDir = () => program.opts<{ dataDir?: string }>().dataDir;

  program.command('connect [agent]')
    .description(`Let an AI agent use Goaal: claude (Claude Code and Claude Desktop), ${AGENTS.slice(2).join(', ')}, or one of ${AGENTS.slice(0, 2).join(', ')}. With no agent, connects every one found.`)
    .option('--print', 'Print the MCP settings to paste into any other agent instead')
    .action(async (agent: string | undefined, options: { print?: boolean }) => {
      const command = goaalCommand(dataDir());
      if (options.print) { console.log(configSnippet(command)); return; }
      const results = await connectAgents(resolveAgents(agent), command);
      report(results);
      if (!results.some(result => result.status === 'connected')) {
        console.log('\nNo supported agent was found. Add Goaal to your agent with these settings:\n');
        console.log(configSnippet(command));
        process.exitCode = 1;
      }
    });

  program.command('disconnect [agent]').description('Remove Goaal from an AI agent (default: every agent)')
    .action(async (agent: string | undefined) => report(await disconnectAgents(resolveAgents(agent))));

  program.command('uninstall').description('Remove the Goaal app from this computer; your goals are kept unless you pass --delete-data')
    .option('-y, --yes', 'Do not ask for confirmation')
    .option('--delete-data', 'Also delete your goals, notes, chats, and attachments')
    .action(async (options: { yes?: boolean; deleteData?: boolean }) => {
      if (!BINARY_ROOT) {
        throw new Error('This Goaal was installed with npm or runs from source. Remove it with npm uninstall -g goaal.');
      }
      const binary = process.execPath;
      const data = createWorkspaceRepository(dataDir()).directory;
      if (!options.yes) {
        const what = options.deleteData ? `Goaal and ALL your goals in ${data}` : `Goaal (your goals in ${data} are kept)`;
        if (!await confirm(`Remove ${what}?`)) { console.log('Nothing was removed. Pass --yes to skip this question.'); return; }
      }
      await stopPreview({ directory: dataDir() }).catch(() => {});
      // Only remove agent entries that start this binary, not another Goaal install's.
      report(await disconnectAgents(AGENTS, {}, goaalCommand(dataDir())));
      for (const file of await removePathLines(homedir())) console.log(`Removed Goaal from PATH in ${file}`);
      if (process.platform === 'win32' && removeWindowsPath(dirname(binary))) console.log('Removed Goaal from your user PATH');
      const cache = await removeUnpackedApp();
      if (cache) console.log(`Removed the unpacked app from ${cache}`);
      if (options.deleteData) {
        await rm(data, { recursive: true, force: true });
        console.log(`Deleted your Goaal data in ${data}`);
      } else if (existsSync(data)) console.log(`Kept your goals in ${data}`);
      await removeBinary(binary);
      console.log(`Removed ${binary}. Goaal is uninstalled.`);
    });
}
