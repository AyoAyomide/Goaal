#!/usr/bin/env node
// Writes dist/third-party-notices.txt: the licence of each library in the goaal program, the server and the
// web app. The server serves dist/, so people can read them at /third-party-notices.txt.
// Run it after `npm run build:web`.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGETS = ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc'];
interface Library { name: string; license: string; texts: string[] }

const isNotice = (name: string): boolean => /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(name) && !/\.(rs|toml|json|html)$/i.test(name);
function textsIn(folder: string): string[] {
  const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
  const own = entries.filter(entry => entry.isFile() && isNotice(entry.name));
  // C code that a crate carries, such as QuickJS, has its licence in a folder of its own.
  const inside = entries.filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap(({ name }) => readdirSync(join(folder, name), { withFileTypes: true }).filter(entry => entry.isFile() && isNotice(entry.name)).map(entry => ({ name: join(name, entry.name) })));
  return [...own, ...inside].map(({ name }) => readFileSync(join(folder, name), 'utf8').replaceAll('\r\n', '\n').trim());
}
// For a library that says MIT and carries no text.
const mit = (authors: string[]): string => `MIT License

Copyright (c) ${authors.join(', ') || 'the authors'}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const library = (name: string, license: string | null | undefined, folder: string, authors: string[] = []): Library => {
  const texts = textsIn(folder);
  // Such a library can also carry the licence of the C code in it, so its own text is needed too.
  const hasOwn = readdirSync(folder).some(isNotice);
  return { name, license: license ?? 'see below', texts: !hasOwn && license?.includes('MIT') ? [mit(authors), ...texts] : texts };
};

interface Metadata {
  packages: { id: string; name: string; version: string; license: string | null; authors: string[]; manifest_path: string; source: string | null }[];
  resolve: { root: string | null; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
}
function crates(): Library[] {
  const args = ['metadata', '--format-version=1', '--locked', ...TARGETS.flatMap(target => ['--filter-platform', target])];
  const { packages, resolve } = JSON.parse(execFileSync('cargo', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })) as Metadata;
  // Only what is linked in: not the tools that build it or test it.
  const nodes = new Map(resolve.nodes.map(node => [node.id, node]));
  const used = new Set<string>();
  const visit = (id: string): void => {
    if (used.has(id)) return;
    used.add(id);
    for (const { pkg, dep_kinds } of nodes.get(id)!.deps) if (dep_kinds.some(({ kind }) => kind === null)) visit(pkg);
  };
  visit(packages.find(item => item.name === 'goaal' && item.source === null)!.id);
  return packages.filter(item => used.has(item.id) && item.source !== null)
    .map(item => library(`${item.name} ${item.version}`, item.license, dirname(item.manifest_path), item.authors));
}

// Of the AI library, the server has only a small part, without most of what it needs itself. scripts/build-server.ts
// refuses to pack a library that is not named here.
const SERVER = ['@modelcontextprotocol/sdk', 'ajv', 'ajv-formats', 'content-type', 'hono', 'jose', 'proper-lockfile', 'ws', 'zod', 'zod-to-json-schema'];
// The npm libraries in the server and the web app, with everything they need themselves.
function npm(): Library[] {
  const found = new Map<string, Library>();
  const visit = (name: string, from: string): void => {
    let folder = from;
    while (!existsSync(join(folder, 'node_modules', name, 'package.json'))) {
      if (folder === dirname(folder)) return; // Optional, and not installed.
      folder = dirname(folder);
    }
    folder = join(folder, 'node_modules', name);
    if (found.has(folder)) return;
    const own = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version: string; license?: string; dependencies?: Record<string, string> };
    found.set(folder, library(`${name} ${own.version}`, own.license, folder));
    // Tailwind only makes styles while building. What it needs for that is not in the app.
    if (name !== 'tailwindcss' && name !== '@modelcontextprotocol/sdk') for (const next of Object.keys(own.dependencies ?? {})) visit(next, folder);
  };
  for (const name of SERVER) visit(name, join(ROOT, 'packages/server'));
  for (const name of ['@fontsource/inter', '@fontsource/plus-jakarta-sans', '@fontsource/jetbrains-mono', '@lucide/vue', '@primeuix/themes', 'dompurify', 'highlight.js', 'marked', 'primevue', 'tailwindcss', 'vue', 'workbox-window']) visit(name, join(ROOT, 'packages/app'));
  return [...found.values()];
}

const libraries = [...crates(), ...npm()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
// Many libraries share one text word for word.
const byText = new Map<string, string[]>();
for (const { name, texts } of libraries) for (const text of new Set(texts)) byText.set(text, [...(byText.get(text) ?? []), name]);
const line = '='.repeat(80);
const without = libraries.filter(({ texts }) => !texts.length);
writeFileSync(join(ROOT, 'dist', 'third-party-notices.txt'), [
  'Goaal is made with these libraries. Their licences follow the list.', '',
  ...libraries.map(({ name, license }) => `${name} (${license})`), '',
  ...[...byText].flatMap(([text, names]) => [line, names.join(', '), line, '', text, '']),
].join('\n'));
console.log(`${libraries.length} libraries, ${byText.size} licence texts. Without a text of their own: ${without.map(({ name, license }) => `${name} (${license})`).join(', ') || 'none'}.`);
