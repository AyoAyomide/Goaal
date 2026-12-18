// `goaal connect`: adds Goaal's MCP server to AI agents' settings, pointing at this exact
// goaal (the installed binary, or node plus this script), so the path cannot go stale
// the way a hand-written config can. `goaal disconnect` and `goaal uninstall` remove it.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { BINARY_ROOT } from './paths.ts';

export const SERVER_NAME = 'goaal';
export const AGENTS = ['claude-code', 'claude-desktop', 'cursor', 'codex'] as const;
export type Agent = typeof AGENTS[number];
// `claude` means both Claude apps; no name means every agent found on this computer.
export const AGENT_GROUPS: Record<string, readonly Agent[]> = {
  claude: ['claude-code', 'claude-desktop'],
  'claude-code': ['claude-code'],
  'claude-desktop': ['claude-desktop'],
  cursor: ['cursor'],
  codex: ['codex'],
};

export interface McpCommand { command: string; args: string[] }
export interface ConnectResult { agent: Agent; status: 'connected' | 'removed' | 'not-found' | 'skipped'; where?: string; note?: string }
export interface ConnectOptions { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }

// How an agent should start this goaal's MCP server.
export function goaalCommand(dataDir?: string): McpCommand {
  const script = BINARY_ROOT ? [] : [realpathSync(process.argv[1])];
  const data = dataDir ? ['--data-dir', resolve(dataDir)] : [];
  return { command: process.execPath, args: [...script, ...data, 'mcp'] };
}

export function configSnippet(command: McpCommand): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: command } }, null, 2);
}

export function resolveAgents(name?: string): readonly Agent[] {
  if (!name) return AGENTS;
  const agents = AGENT_GROUPS[name.toLowerCase()];
  if (!agents) throw new Error(`Unknown agent "${name}". Use one of: ${Object.keys(AGENT_GROUPS).join(', ')}; or --print for any other agent.`);
  return agents;
}

function paths({ home = homedir(), env = process.env, platform = process.platform }: ConnectOptions) {
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  return {
    claudeCodeConfig: join(home, '.claude.json'),
    claudeDesktopConfig: platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : platform === 'win32' ? join(appData, 'Claude', 'claude_desktop_config.json')
        : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', 'claude_desktop_config.json'),
    cursorConfig: join(home, '.cursor', 'mcp.json'),
    codexConfig: join(env.CODEX_HOME || join(home, '.codex'), 'config.toml'),
  };
}

// Finds a program on PATH, the way a shell would.
function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const extensions = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const folder of (env.PATH || '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(folder, name + extension.toLowerCase());
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.goaal-${process.pid}.tmp`;
  await writeFile(temporary, text);
  await rename(temporary, file);
}

// Reads a JSON settings file without ever overwriting one that does not parse.
async function readJson(file: string): Promise<Record<string, unknown>> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* reported below */ }
  throw new Error(`${file} is not valid JSON, so Goaal left it alone. Fix it, or add Goaal by hand (goaal connect --print).`);
}

type Servers = Record<string, unknown>;
const serversOf = (config: Record<string, unknown>): Servers =>
  config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers) ? config.mcpServers as Servers : {};
const sameCommand = (entry: unknown, command: McpCommand): boolean =>
  typeof entry === 'object' && entry !== null && (entry as { command?: unknown }).command === command.command;

async function setJsonServer(file: string, command: McpCommand | null, onlyIf?: McpCommand): Promise<boolean> {
  const config = await readJson(file);
  const servers = { ...serversOf(config) };
  if (command) servers[SERVER_NAME] = command;
  else {
    if (!(SERVER_NAME in servers) || (onlyIf && !sameCommand(servers[SERVER_NAME], onlyIf))) return false;
    delete servers[SERVER_NAME];
  }
  await writeAtomic(file, JSON.stringify({ ...config, mcpServers: servers }, null, 2) + '\n');
  return true;
}

// Codex keeps MCP servers in TOML: [mcp_servers.goaal] plus optional sub-tables.
const CODEX_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:goaal|"goaal")\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const TABLE_HEADER = /^\s*\[/;
function withoutCodexServer(text: string): { text: string; found: boolean; block: string } {
  const kept: string[] = [];
  const removed: string[] = [];
  let skipping = false;
  for (const line of text.split(/\r?\n/)) {
    if (TABLE_HEADER.test(line)) skipping = CODEX_HEADER.test(line);
    (skipping ? removed : kept).push(line);
  }
  return { text: kept.join('\n').replace(/\n{3,}$/, '\n\n'), found: removed.length > 0, block: removed.join('\n') };
}
async function setCodexServer(file: string, command: McpCommand | null, onlyIf?: McpCommand): Promise<boolean> {
  let text = '';
  try { text = await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const current = withoutCodexServer(text);
  if (!command) {
    if (!current.found || (onlyIf && !current.block.includes(`command = ${JSON.stringify(onlyIf.command)}`))) return false;
    await writeAtomic(file, current.text.trimEnd() + '\n');
    return true;
  }
  // JSON strings are valid TOML basic strings.
  const block = `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(command.command)}\nargs = ${JSON.stringify(command.args)}\n`;
  const rest = current.text.trimEnd();
  await writeAtomic(file, (rest ? rest + '\n\n' : '') + block);
  return true;
}

// Claude Code owns ~/.claude.json and rewrites it while running, so use its own CLI when
// it is installed; edit the file only when it is not.
function runClaude(claude: string, args: string[], platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  const windows = platform === 'win32';
  const quoted = windows ? args.map(arg => /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg) : args;
  const result = spawnSync(windows ? `"${claude}"` : claude, quoted, { env, shell: windows, encoding: 'utf8', timeout: 30000 });
  return result.status === 0;
}

async function connectOne(agent: Agent, command: McpCommand | null, options: ConnectOptions, onlyIf?: McpCommand): Promise<ConnectResult> {
  const { env = process.env, platform = process.platform } = options;
  const where = paths(options);
  switch (agent) {
    case 'claude-code': {
      const claude = findOnPath('claude', env, platform);
      if (claude && !onlyIf) {
        runClaude(claude, ['mcp', 'remove', SERVER_NAME, '--scope', 'user'], platform, env);
        if (!command) return { agent, status: 'removed', where: 'claude mcp (user scope)' };
        if (!runClaude(claude, ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', command.command, ...command.args], platform, env)) {
          throw new Error('claude mcp add failed. Run goaal connect --print and add Goaal to Claude Code by hand.');
        }
        return { agent, status: 'connected', where: 'claude mcp (user scope)', note: 'Restart Claude Code sessions to load it.' };
      }
      if (!existsSync(where.claudeCodeConfig)) return { agent, status: 'not-found' };
      const changed = await setJsonServer(where.claudeCodeConfig, command, onlyIf);
      return { agent, status: command ? 'connected' : changed ? 'removed' : 'skipped', where: where.claudeCodeConfig };
    }
    case 'claude-desktop': {
      if (!existsSync(dirname(where.claudeDesktopConfig))) return { agent, status: 'not-found' };
      const changed = await setJsonServer(where.claudeDesktopConfig, command, onlyIf);
      return { agent, status: command ? 'connected' : changed ? 'removed' : 'skipped', where: where.claudeDesktopConfig, note: command ? 'Quit and reopen Claude Desktop to load it.' : undefined };
    }
    case 'cursor': {
      if (!existsSync(dirname(where.cursorConfig))) return { agent, status: 'not-found' };
      const changed = await setJsonServer(where.cursorConfig, command, onlyIf);
      return { agent, status: command ? 'connected' : changed ? 'removed' : 'skipped', where: where.cursorConfig };
    }
    case 'codex': {
      if (!existsSync(dirname(where.codexConfig))) return { agent, status: 'not-found' };
      const changed = await setCodexServer(where.codexConfig, command, onlyIf);
      return { agent, status: command ? 'connected' : changed ? 'removed' : 'skipped', where: where.codexConfig };
    }
  }
}

export async function connectAgents(agents: readonly Agent[], command: McpCommand, options: ConnectOptions = {}): Promise<ConnectResult[]> {
  const results: ConnectResult[] = [];
  for (const agent of agents) results.push(await connectOne(agent, command, options));
  return results;
}

// With onlyIf, an entry is removed only when it starts that same command, so uninstalling
// one copy of Goaal never removes another copy's (for example an npm install's) entry.
export async function disconnectAgents(agents: readonly Agent[], options: ConnectOptions = {}, onlyIf?: McpCommand): Promise<ConnectResult[]> {
  const results: ConnectResult[] = [];
  for (const agent of agents) results.push(await connectOne(agent, null, options, onlyIf));
  return results;
}
