#!/usr/bin/env node
// Makes public/social-card.png (1280x640) from social-card.html, with the brand's own fonts and colours, and the
// board and logo of the landing page. Run it after `npm run build:website`, then build again.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const OUT = fileURLToPath(new URL('../public/social-card.png', import.meta.url));
const TYPES: Record<string, string> = { html: 'text/html', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2', svg: 'image/svg+xml' };

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, colorScheme: 'light', reducedMotion: 'reduce', locale: 'en-US' });
  // Nothing goes over the network: every file comes from the repo.
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    const file = pathname === '/social-card.html'
      ? fileURLToPath(new URL('./social-card.html', import.meta.url))
      : DIST + pathname.replace(/\/$/, '/index.html');
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: readFileSync(file), contentType: TYPES[file.split('.').pop() ?? ''] ?? 'application/octet-stream' });
  });

  await page.goto('http://goaal.test/');
  const board = await page.locator('#hero-demo').innerHTML();
  const logo = await page.locator('.site-nav .brand-link svg').evaluate(svg => svg.outerHTML);

  await page.goto('http://goaal.test/social-card.html');
  await page.evaluate(parts => {
    document.querySelector('#board')!.innerHTML = parts.board;
    document.querySelector('.brand')!.insertAdjacentHTML('afterbegin', parts.logo);
  }, { board, logo });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const wide = await page.evaluate(() => [...document.querySelectorAll('.links span, h1, .gcard-title')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
  if (wide.length) throw new Error(`This text does not fit: ${wide.join(', ')}`);
  await sharp(await page.screenshot()).png({ compressionLevel: 9 }).toFile(OUT);
  console.log('Wrote', OUT);
} finally {
  await browser.close();
}
