#!/usr/bin/env node
// Builds release/goaal.mcpb, a one-click Claude Desktop extension. The MCP server is
// bundled into one JavaScript file that runs on the Node that ships with Claude Desktop
// (macOS and Windows), so users need neither Node nor the goaal binary for it.
// It uses the same data folder as the installed app (~/.goaal) unless the user picks another.
//
//   node scripts/build-mcpb.ts
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORK = join(ROOT, '.mcpb');
const OUT = join(ROOT, 'release', 'goaal.mcpb');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

// Tool names and descriptions, straight from the server's own definitions.
const load = async (file: string) => import(pathToFileURL(join(ROOT, 'packages', 'core', 'src', 'tools', file)).href);
const [{ GOAL_TOOLS }, { WORK_TOOLS }, { CHAT_TOOLS }, { ATTACHMENT_TOOLS }] = await Promise.all([load('goal-tools.ts'), load('work-tools.ts'), load('chat-tools.ts'), load('attachment-tools.ts')]);
const tools = Object.entries({ ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS })
  .map(([name, tool]) => ({ name, description: (tool as { description: string }).description }));

rmSync(WORK, { recursive: true, force: true });
mkdirSync(join(WORK, 'server'), { recursive: true });
mkdirSync(join(WORK, 'packages', 'core', 'protocol'), { recursive: true });
execFileSync('bun', ['build', join(ROOT, 'packages', 'cli', 'bin', 'mcp.ts'), '--target=node', '--format=esm', '--minify', '--outfile', join(WORK, 'server', 'index.js')], { cwd: ROOT, stdio: 'inherit' });
// packages/core/src/local/paths.ts finds the package root by its package.json, and reads these files from it.
writeFileSync(join(WORK, 'package.json'), JSON.stringify({ name: 'goaal', version: pkg.version, type: 'module', private: true }, null, 2) + '\n');
copyFileSync(join(ROOT, 'packages', 'core', 'protocol', 'chat-protocol.json'), join(WORK, 'packages', 'core', 'protocol', 'chat-protocol.json'));
copyFileSync(join(ROOT, 'packages', 'app', 'public', 'icons', 'icon-512.png'), join(WORK, 'icon.png'));
copyFileSync(join(ROOT, 'LICENSE'), join(WORK, 'LICENSE'));

const manifest = {
  manifest_version: '0.3',
  name: 'goaal',
  display_name: 'Goaal',
  version: pkg.version,
  description: 'Goaal is a goal board where you and your AI agents plan, chat and get things done.',
  long_description: 'Plan goals with your AI agents. Let agents work together in task chats: claim, hand off, resume. Share goals with your team, end-to-end encrypted. Goaal keeps your goals, tasks, notes, chats, and attached files in a folder on your computer (~/.goaal by default). Claude can list, create, and update them. Install the goaal app as well to see and edit the same goals in your browser.',
  author: { name: 'Goaal contributors', url: 'https://github.com/AyoAyomide/Goaal' },
  homepage: 'https://github.com/AyoAyomide/Goaal#readme',
  repository: { type: 'git', url: 'https://github.com/AyoAyomide/Goaal.git' },
  support: 'https://github.com/AyoAyomide/Goaal/issues',
  license: pkg.license,
  keywords: ['goals', 'tasks', 'planner', 'todo'],
  icon: 'icon.png',
  server: {
    type: 'node',
    entry_point: 'server/index.js',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/index.js'],
      env: { GOAAL_DATA_DIR: '${user_config.data_dir}' },
    },
  },
  user_config: {
    data_dir: {
      type: 'directory',
      title: 'Goaal data folder',
      description: 'Where your goals are stored. Keep the default to share them with the goaal app.',
      default: '${HOME}/.goaal',
      required: false,
    },
  },
  tools,
  // Goals are saved in SQLite, which is built into Node from 22.13 on.
  compatibility: { platforms: ['darwin', 'win32'], runtimes: { node: '>=22.13.0' } },
};
writeFileSync(join(WORK, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

mkdirSync(join(ROOT, 'release'), { recursive: true });
const mcpb = ['-y', '@anthropic-ai/mcpb@2.1.2'];
execFileSync('npx', [...mcpb, 'validate', join(WORK, 'manifest.json')], { stdio: 'inherit', shell: process.platform === 'win32' });
execFileSync('npx', [...mcpb, 'pack', WORK, OUT], { stdio: 'inherit', shell: process.platform === 'win32' });
rmSync(WORK, { recursive: true, force: true });
console.log(`Done: ${OUT} (${tools.length} tools)`);
