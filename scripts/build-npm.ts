#!/usr/bin/env node
// Makes the npm packages in release/npm/ from the programs in release/: goaal-cli with a small
// launcher, and one package for each system with its program. npm installs only the one that fits.
//
//   node scripts/build-npm.ts [--here]     --here: only this computer's system, for a test
//
// Publish the system packages first: goaal-cli needs them.
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RELEASE = join(ROOT, 'release');
const OUT = join(RELEASE, 'npm');
// The names in the packages follow Node's process.platform. The release files keep their own names.
const SYSTEMS = [
  { os: 'darwin', cpu: 'arm64', file: 'goaal-darwin-arm64' },
  { os: 'darwin', cpu: 'x64', file: 'goaal-darwin-x64' },
  { os: 'linux', cpu: 'arm64', file: 'goaal-linux-arm64', libc: ['glibc'] },
  { os: 'linux', cpu: 'x64', file: 'goaal-linux-x64', libc: ['glibc'] },
  { os: 'win32', cpu: 'x64', file: 'goaal-windows-x64.exe' },
];

const own = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const shared = { version: own.version, homepage: own.homepage, bugs: own.bugs, repository: own.repository, license: own.license, publishConfig: { access: 'public' } };
const write = (folder: string, manifest: object): void => writeFileSync(join(folder, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
const isHere = process.argv.includes('--here');
const systems = SYSTEMS.filter(({ os, cpu }) => !isHere || (os === process.platform && cpu === process.arch));

rmSync(OUT, { recursive: true, force: true });
for (const { os, cpu, file, libc } of systems) {
  const source = join(RELEASE, file);
  if (!existsSync(source)) throw new Error(`${source} is missing. Build the program for ${os}-${cpu} first.`);
  const folder = join(OUT, `goaal-cli-${os}-${cpu}`);
  const program = os === 'win32' ? 'goaal.exe' : 'goaal';
  mkdirSync(folder, { recursive: true });
  copyFileSync(source, join(folder, program));
  chmodSync(join(folder, program), 0o755);
  for (const name of ['LICENSE', 'dist/third-party-notices.txt']) copyFileSync(join(ROOT, name), join(folder, name.split('/').at(-1)!));
  write(folder, {
    name: `goaal-cli-${os}-${cpu}`, ...shared, description: `The goaal program for ${os} ${cpu}. Install goaal-cli instead.`,
    // Windows on Arm runs the x64 program.
    os: [os], cpu: os === 'win32' ? ['x64', 'arm64'] : [cpu], ...(libc ? { libc } : {}), files: [program, 'third-party-notices.txt'],
  });
}
const main = join(OUT, 'goaal-cli');
cpSync(join(ROOT, 'npm'), main, { recursive: true });
for (const name of ['LICENSE', 'README.md']) copyFileSync(join(ROOT, name), join(main, name));
// Until 2.0, `goaal connect` wrote these paths into the settings of AI apps. They must keep working.
for (const [path, start] of [['build/cli/bin/goaal.js', 'start.js'], ['build/cli/bin/mcp.js', 'mcp.js'], ['build/cli/server/mcp.js', 'mcp.js']]) {
  mkdirSync(join(main, path, '..'), { recursive: true });
  writeFileSync(join(main, path), `#!/usr/bin/env node\nimport '../../../${start}';\n`);
}
write(main, {
  name: 'goaal-cli', ...shared, description: own.description, mcpName: own.mcpName, keywords: own.keywords, type: 'module',
  bin: { goaal: 'start.js', 'goaal-cli': 'start.js', 'goaal-mcp': 'mcp.js' }, files: ['*.js', 'build/'], engines: { node: '>=20' },
  optionalDependencies: Object.fromEntries(SYSTEMS.map(({ os, cpu }) => [`goaal-cli-${os}-${cpu}`, own.version])),
});
console.log(`Done: ${systems.length + 1} packages in ${OUT}`);
