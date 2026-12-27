import { join } from 'node:path';
import type { Json, Scenario } from '../scenario.ts';

// The help of every command. Commands are found in the help itself, so a new one is never missed.
export async function help(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const list = async (words: string[]): Promise<void> => {
    const { out, code } = await c.quiet(...words, '--help');
    const names = [...(/^Commands:\n((?: .*\n)+)/m.exec(out)?.[1] ?? '').matchAll(/^ {2}([a-z][\w-]*)(?:\|[\w-]+)?(?: |$)/gm)].map(match => match[1]).filter(name => name !== 'help');
    const all = words.length ? names : TOP;
    s.add({ do: 'help', on: c.name, command: words.join(' '), hasCommands: all.length > 0, exit: code, text: out });
    for (const name of all) await list([...words, name]);
  };
  await list([]);
  for (const args of [['help'], ['help', 'task', 'add'], ['task', 'help'], ['--version'], ['nonsense'], ['task', 'nonsense'], ['task'], ['config'], ['list', '--nonsense'], ['help', 'nonsense']]) await c.cli(...args);
  await c.cli('config', 'get');
  await c.cli('config', 'get', 'open');
  await c.cli('config', 'get', 'colour');
  await c.cli('config', 'set', 'open', 'hosted');
  await c.cli('config', 'set', 'open', 'sideways');
  await c.cli('config', 'set', 'hosted-url', 'https://example.com/app');
  await c.cli('config', 'set', 'hosted-url', 'javascript:alert(1)');
  await c.cli('config', 'set', 'name', '  Sam é ');
  await c.cli('config', 'get', 'name');
  await c.cli('config', 'set', 'name', '');
  await c.cli('config', 'get');
}
// `goaal --help` puts these in groups of its own.
const TOP = ['start', 'status', 'stop', 'pair', 'unpair', 'config', 'uninstall', 'list', 'tree', 'search', 'goal', 'task', 'deadline', 'attachment', 'share', 'export', 'import', 'connect', 'disconnect', 'chat', 'mcp', 'events', 'relay'];

const SETTINGS = ['.claude.json', 'Library/Application Support/Claude/claude_desktop_config.json', '.config/Claude/claude_desktop_config.json', '.cursor/mcp.json', '.codex/config.toml', 'claude-calls.txt', '.zshrc'];

// connect, disconnect and uninstall, in a made-up home folder with a made-up claude command.
export async function install(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const program = c.install();
  const run = (...args: string[]) => c.cliWith({ program }, ...args);
  const show = (): void => { for (const name of SETTINGS) { const text = c.read(name); if (text !== null) s.add({ do: 'file', on: c.name, name, text }); } };
  await run('connect');
  await run('connect', '--print');
  await run('connect', 'copilot');
  s.note('With other settings in the files');
  c.file('.claude.json', '{"numStartups":3,"mcpServers":{"other":{"command":"x"}},"z":1,"a":{"b":[1.0,2]}}');
  c.file(SETTINGS[process.platform === 'darwin' ? 1 : 2], '');
  c.file('.cursor/mcp.json', '{\n\t"mcpServers": {}\n}\n');
  c.file('.codex/config.toml', '# My settings\nmodel = "gpt"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.goaal]\ncommand = "old"\n\n[mcp_servers.goaal.env]\nA = "1"\n\n[profiles.work] # mine\nmodel = \'o\'\n');
  await run('connect');
  show();
  await run('connect', 'cursor');
  await run('--data-dir', join(c.home, 'other data'), 'connect', 'codex');
  show();
  await run('disconnect', 'claude-code');
  await run('disconnect', 'cursor');
  await run('disconnect', 'cursor');
  show();
  c.file('.cursor/mcp.json', '{broken');
  await run('connect', 'cursor');
  s.note('With the claude command');
  c.script(join(c.home, 'bin', 'claude'), `echo "$@" >> "${c.home}/claude-calls.txt"`);
  await run('connect', 'claude');
  await run('disconnect', 'claude');
  show();
  s.note('Removing Goaal');
  c.file('.cursor/mcp.json', '{}');
  c.file('.zshrc', `export A=1\n\n# Added by the Goaal installer\nexport PATH="${c.home}/bin:$PATH"\n\nalias b=c\n`);
  await run('goal', 'create', 'Kept after an uninstall');
  await run('connect', 'cursor');
  await run('uninstall');
  s.add({ do: 'file', on: c.name, name: 'the program', exists: c.read('bin/goaal') !== null });
  await run('uninstall', '--yes').catch((error: Json) => s.add({ do: 'note', text: `Not run: ${error.message.split('\n')[0]}` }));
  show();
  s.add({ do: 'file', on: c.name, name: 'the program', exists: c.read('bin/goaal') !== null });
  c.saveData();
}
