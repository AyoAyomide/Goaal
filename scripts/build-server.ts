#!/usr/bin/env node
// Makes the npm package goaal-server in build/goaal-server: the server as JavaScript, with its libraries in it, and
// the web app. It runs on Node.js and on Cloudflare. Run it after `npm run build:web`,
// and after `npm run build:notices` to pack it.
//
//   node scripts/build-server.ts [--pack]     --pack: also writes build/goaal-server-<version>.tgz, as npm publishes it
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER = join(ROOT, 'packages', 'server');
const BUILD = join(ROOT, 'build');
const OUT = join(BUILD, 'goaal-server');
const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('Run npm run build:web first.');
rmSync(BUILD, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// All files are next to each other, because the server starts preview-worker.js from its own folder.
const libraries = new Set<string>();
const bundle = (input: Record<string, string>, target: 'node' | 'webworker'): Promise<unknown> => build({
  plugins: [{
    name: 'libraries',
    generateBundle(_options, files) {
      for (const file of Object.values(files)) for (const id of file.type === 'chunk' ? file.moduleIds : []) {
        const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id)?.[1];
        if (name) libraries.add(name);
      }
    },
  }],
  configFile: false, envDir: false, root: SERVER, logLevel: 'warn', publicDir: false,
  ssr: { noExternal: true, target },
  build: {
    ssr: true, outDir: join(OUT, 'server'), emptyOutDir: false, target: 'es2023', minify: false,
    rolldownOptions: { input, external: ['cloudflare:workers', /^node:/], output: { entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' } },
  },
});
await bundle({
  start: join(SERVER, 'src/node/start.ts'),
  'preview-worker': join(SERVER, 'src/node/preview-worker.ts'),
  'move-workspace': join(SERVER, 'scripts/move-workspace.ts'),
}, 'node');
await bundle({ cloudflare: join(SERVER, 'src/cloudflare/index.ts') }, 'webworker');
chmodSync(join(OUT, 'server', 'start.js'), 0o755);

cpSync(join(ROOT, 'dist'), join(OUT, 'dist'), { recursive: true });
cpSync(join(ROOT, 'LICENSE'), join(OUT, 'LICENSE'));
cpSync(join(SERVER, '.env.example'), join(OUT, '.env.example'));
cpSync(join(SERVER, 'npm-readme.md'), join(OUT, 'README.md'));
const wrangler = readFileSync(join(SERVER, 'wrangler.jsonc'), 'utf8');
// Without goaal.app's own values: whoever hosts the package gives theirs.
const packed = wrangler.replace(/^ *"\$schema".*\n/m, '').replace('"src/cloudflare/index.ts"', '"server/cloudflare.js"')
  .replace(/^ *\/\/ These five are goaal\.app's own\..*\n/m, '    // Give the first four with every deploy. While they are empty, every request is refused.\n')
  .replace(/^ *\/\/ The relay for shared goals:.*\n.*"services".*\n/m, '')
  .replace(/^( *"GOAAL_(?:AUTH_NAME|AUTH_URL|AUTH_ISSUER|AUTH_AUDIENCE|AUTH_KEYS|ALLOWED_ORIGINS|MCP_URL|RELAY_URL)": )".*",$/gm, '$1"",');
// With a name of ours, people on a server that ran without one would not find their goals.
if (!packed.includes('"server/cloudflare.js"') || !packed.includes('"GOAAL_AUTH_NAME": ""') || /\$schema|goaal\.app|"services"/.test(packed)) throw new Error('wrangler.jsonc has changed. Update scripts/build-server.ts.');
writeFileSync(join(OUT, 'wrangler.jsonc'), packed);
writeFileSync(join(OUT, 'package.json'), JSON.stringify({
  name: 'goaal-server',
  version: root.version,
  description: 'The server of Goaal, a goal board where you and your AI agents plan, chat and get things done. For your own computer, or to host it for others.',
  keywords: root.keywords,
  homepage: root.homepage,
  bugs: root.bugs,
  repository: root.repository,
  license: root.license,
  type: 'module',
  engines: root.engines,
  bin: { 'goaal-server': 'server/start.js' },
  files: ['server', 'dist', 'wrangler.jsonc', '.env.example'],
}, null, 2) + '\n');

if (process.argv.includes('--pack')) {
  const file = join(ROOT, 'dist', 'third-party-notices.txt');
  if (!existsSync(file)) throw new Error('Run npm run build:notices first.');
  const notices = readFileSync(file, 'utf8');
  const missing = [...libraries].filter(name => !notices.includes(`\n${name} `));
  if (missing.length) throw new Error(`These libraries have no licence in the notices: ${missing.join(', ')}. Add them to scripts/build-notices.ts.`);
  execFileSync('npm', ['pack', OUT, '--pack-destination', BUILD, '--silent'], { stdio: 'inherit', shell: process.platform === 'win32' });
}
