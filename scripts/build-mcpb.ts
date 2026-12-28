#!/usr/bin/env node
// Builds release/goaal.mcpb, a one-click Claude Desktop extension with the goaal programs for macOS
// and Windows from release/. `lipo` joins the two Mac programs into one file. On Linux that is llvm-lipo, from the package llvm.
// It uses the same data folder as the installed app (~/.goaal) unless the user picks another.
//
//   node scripts/build-mcpb.ts [--here]     --here: only this Mac's program, for a test
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORK = join(ROOT, '.mcpb');
const RELEASE = join(ROOT, 'release');
const OUT = join(RELEASE, 'goaal.mcpb');
const isHere = process.argv.includes('--here');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const all = JSON.parse(readFileSync(join(ROOT, 'packages', 'cli', 'tools', 'src', 'tools.json'), 'utf8')) as { name: string; description: string }[];
const tools = all.map(({ name, description }) => ({ name, description }));

rmSync(WORK, { recursive: true, force: true });
mkdirSync(join(WORK, 'server'), { recursive: true });
const mac = join(WORK, 'server', 'goaal');
const macPrograms = isHere ? [`goaal-darwin-${process.arch}`] : ['goaal-darwin-arm64', 'goaal-darwin-x64'];
// Each half keeps its own signature.
execFileSync(process.platform === 'darwin' ? 'lipo' : 'llvm-lipo', ['-create', ...macPrograms.map(name => join(RELEASE, name)), '-output', mac]);
chmodSync(mac, 0o755);
if (!isHere) copyFileSync(join(RELEASE, 'goaal-windows-x64.exe'), join(WORK, 'server', 'goaal.exe'));
copyFileSync(join(ROOT, 'packages', 'app', 'public', 'icons', 'icon-512.png'), join(WORK, 'icon.png'));
copyFileSync(join(ROOT, 'LICENSE'), join(WORK, 'LICENSE'));
copyFileSync(join(ROOT, 'dist', 'third-party-notices.txt'), join(WORK, 'third-party-notices.txt'));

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
    type: 'binary',
    entry_point: 'server/goaal',
    mcp_config: {
      command: '${__dirname}/server/goaal',
      args: ['mcp'],
      env: { GOAAL_DATA_DIR: '${user_config.data_dir}' },
      platform_overrides: { win32: { command: '${__dirname}/server/goaal.exe' } },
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
  compatibility: { platforms: ['darwin', 'win32'] },
};
writeFileSync(join(WORK, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const mcpb = ['-y', '@anthropic-ai/mcpb@2.1.2'];
execFileSync('npx', [...mcpb, 'validate', join(WORK, 'manifest.json')], { stdio: 'inherit', shell: process.platform === 'win32' });
execFileSync('npx', [...mcpb, 'pack', WORK, OUT], { stdio: 'inherit', shell: process.platform === 'win32' });
rmSync(WORK, { recursive: true, force: true });
console.log(`Done: ${OUT} (${tools.length} tools)`);
