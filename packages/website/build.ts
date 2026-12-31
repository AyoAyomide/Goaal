#!/usr/bin/env node
// Builds the website, www.goaal.app, in packages/website/dist: the pages, the guide for AI agents, the files in
// public/, and what it shares with the app: the colours, fonts, icons and the script that sets the theme.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileTheme } from '../app/theme-script.ts';
import { llmsFull } from './src/llms.ts';
import { buildSitemapXml, loadCatalog, localizePageHtml } from './src/localize.ts';
import { renderPages, SITE_LOCALES } from './src/pages.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const APP_PUBLIC = join(HERE, '..', 'app', 'public');
const LANG_DIR = join(HERE, 'public', 'brand', 'lang');
const DIST = join(HERE, 'dist');
// With the licences of the fonts and icons.
const SHARED = ['brand', 'icons', ...['inter', 'jetbrains-mono', 'plus-jakarta-sans', 'lucide'].map(name => `licenses/${name}.txt`)];

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
for (const name of SHARED) cpSync(join(APP_PUBLIC, name), join(DIST, name), { recursive: true });
cpSync(join(HERE, 'public'), DIST, { recursive: true });

const write = (name: string, text: string): void => {
  mkdirSync(dirname(join(DIST, name)), { recursive: true });
  writeFileSync(join(DIST, name), text);
};
const pages = renderPages();
let totalPages = 0;
for (const [path, html] of pages) {
  write(`${path.slice(1)}index.html`, html);
  totalPages++;
}
for (const loc of SITE_LOCALES) {
  if (loc.code === 'en') continue;
  const catalog = loadCatalog(LANG_DIR, loc.code);
  for (const [path, html] of pages) {
    const localized = localizePageHtml(html, path, loc.code, loc.og, catalog);
    write(`${loc.code}${path}index.html`, localized);
    totalPages++;
  }
}
// An address that doesn't exist shows the landing page, with status 404 and noindex.
const notFoundHtml = pages.get('/')!
  .replace(/<meta name="robots" content="[^"]*">/, '<meta name="robots" content="noindex, follow">')
  .replace(/\s*<link rel="canonical" href="[^"]*">/, '');
write('404.html', notFoundHtml);
write('sitemap.xml', buildSitemapXml());
write('llms-full.txt', llmsFull);
write('theme.js', compileTheme());
console.log(`Built the website: ${totalPages} pages (${pages.size} routes x ${SITE_LOCALES.length} locales) in ${DIST}`);
