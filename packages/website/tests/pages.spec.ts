// The website, www.goaal.app, as Cloudflare Pages serves it: the pages, the files for search engines and AI agents,
// the redirects, and the links to the app.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { GOAL_TOOLS } from '../../server/src/tools/goal-tools.ts';
import { WORK_TOOLS } from '../../server/src/tools/work-tools.ts';
import { CHAT_TOOLS } from '../../server/src/tools/chat-tools.ts';
import { ATTACHMENT_TOOLS } from '../../server/src/tools/attachment-tools.ts';

const PITCH = 'Goaal is a goal board where you and your AI agents plan, chat and get things done.';
const PAGES = ['/', '/templates/', '/agents/', '/install/', '/terms/', '/privacy/'];

test('robots.txt, sitemap.xml and the llms files are served as text', async ({ request }) => {
  const text = async (path: string) => {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    return response.text();
  };
  expect(await text('/robots.txt')).toContain('Sitemap: https://www.goaal.app/sitemap.xml');
  const sitemap = await text('/sitemap.xml');
  for (const path of [...PAGES, '/llms.txt', '/llms-full.txt']) expect(sitemap).toContain(`<loc>https://www.goaal.app${path}</loc>`);
  expect(sitemap).toContain('<loc>https://goaal.app/</loc>');
  const llms = await text('/llms.txt');
  expect(llms).toMatch(/^# Goaal\n\n> /);
  expect(llms).toContain(PITCH);
  expect(llms).toContain('https://www.goaal.app/llms-full.txt');
  const full = await text('/llms-full.txt');
  const tools = Object.keys({ ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS });
  expect(tools.length).toBeGreaterThan(50);
  for (const name of tools) expect(full, `${name} in llms-full.txt`).toContain(`\`${name}(`);
  for (const command of ['goaal connect [agent]', 'goaal mcp', 'goaal chat join <taskId>', 'goaal share create [goalId]']) expect(full).toContain(command);
});

test('old addresses lead to a page that exists', async ({ request }) => {
  const rules = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split(' '));
  // On this address, by Cloudflare itself.
  for (const [from, to] of rules('../public/_redirects')) {
    const response = await request.get(from, { maxRedirects: 0 });
    expect(response.status(), from).toBe(301);
    expect(response.headers().location, from).toBe(to);
  }
  // On goaal.app: the page that each one names is here.
  for (const [from, to] of rules('../../app/_redirects.goaal')) {
    expect(to, from).toMatch(/^https:\/\/www\.goaal\.app\//);
    expect((await request.get(new URL(to).pathname, { maxRedirects: 0 })).status(), from).toBe(200);
  }
  const missing = await request.get('/no-such-page');
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toContain('Every goal starts with a task.');
  expect(missing.headers()['x-frame-options']).toBe('DENY');
});

test('a browser that saved the app at this address gets the website', async ({ page }) => {
  // The app's worker, which answers every page from its saved copy.
  const old = `self.addEventListener('install', event => { self.skipWaiting(); event.waitUntil(caches.open('app').then(cache => cache.put('/', new Response('<h1>The old app</h1>', { headers: { 'Content-Type': 'text/html' } })))); });
    self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', event => { if (event.request.mode === 'navigate') event.respondWith(caches.match('/')); });`;
  await page.context().route('**/sw.js', route => route.fulfill({ contentType: 'text/javascript', body: old }));
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('The old app');

  await page.context().unroute('**/sw.js');
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())!.update(); }).catch(() => { /* The page opened again. */ });
  await expect(page.locator('h1')).toHaveText('Every goal starts with a task.');
  expect(await page.evaluate(async () => [(await navigator.serviceWorker.getRegistrations()).length, (await caches.keys()).length])).toEqual([0, 0]);
});

test('every link and file of the pages works, and links to the app go to goaal.app', async ({ page, request }) => {
  const own = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    const addresses = await page.locator('[href], [src]').evaluateAll(all => all.map(item => item.getAttribute('href') ?? item.getAttribute('src') ?? ''));
    for (const address of addresses) if (address.startsWith('/')) own.add(address.split('#')[0]);
    await expect(page.getByRole('link', { name: 'Open App' })).toHaveAttribute('href', 'https://goaal.app/');
  }
  for (const address of own) expect((await request.get(address, { maxRedirects: 0 })).status(), address).toBe(200);
});

test('links to the app take along the language and theme that someone chose, and when', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const open = page.getByRole('link', { name: 'Open App' });
  const hrefs = (): Promise<(string | null)[]> => page.locator('a[href^="https://goaal.app/"]').evaluateAll(all => all.map(link => link.getAttribute('href')));
  await page.goto('/templates/');
  await expect(open).toHaveAttribute('href', 'https://goaal.app/');
  await page.locator('[data-theme-toggle]').click();
  await expect(open).toHaveAttribute('href', /^https:\/\/goaal\.app\/#theme=dark\.\d{13}$/);
  await page.locator('[data-locale-toggle]').click();
  await page.locator('[data-locale-code="de"]').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect((await hrefs()).map(href => href?.replace(/\.\d{13}/g, '.TIME'))).toContain('https://goaal.app/?template=family#lang=de.TIME&theme=dark.TIME');
  // And the other way: a link from the app. An older choice from there changes nothing.
  await page.goto('/privacy/#lang=fr.1000&theme=light.1000');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.goto('about:blank');
  await page.goto(`/privacy/#lang=fr.${Date.now()}&theme=light.${Date.now()}`);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(new URL(page.url()).hash).toBe('');
});

test('the landing page renders all brand sections, interactive demo, and JSON-LD, and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  expect((await page.goto('/'))?.status()).toBe(200);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('Every goal starts with a task.');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://www.goaal.app/');
  const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent() ?? '[]') as Array<Record<string, unknown>>;
  expect(ld.some(item => item['@type'] === 'SoftwareApplication')).toBe(true);
  expect(ld.some(item => item['@type'] === 'FAQPage')).toBe(true);
  // Interactive hero task card toggles completion and updates progress
  const taskCard = page.locator('#hero-demo .tree-node-btn').nth(1);
  await taskCard.click();
  await expect(taskCard).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // The app reads an invite after #, which the browser never sends to a server.
  await expect(page.locator('.members-invite-url')).toHaveText(/^https:\/\/goaal\.app\/#join=GOAAL-/);
  // Apps connect by the address. No tool joins a board from a share code.
  await expect(page.locator('#pillar-panel-mcp')).not.toContainText(/share code|goal code/i);
  // White on this green is 5.5:1.
  await expect(page.locator('.hero-cta-row .btn-primary').first()).toHaveCSS('background-color', 'rgb(4, 120, 87)');
});

test('the privacy page says how to delete goals, and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  expect((await page.goto('/privacy/'))?.status()).toBe(200);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('Privacy');
  await expect(page.locator('main')).toContainText('Delete my goals now');
  await expect(page.locator('main')).toContainText('not end-to-end encrypted');
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe('https://www.goaal.app/privacy/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('all brand pages render cleanly in Light and Dark modes with interactive controls', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

  for (const path of PAGES) {
    expect((await page.goto(path))?.status(), path).toBe(200);
    await expect(page.locator('#app'), path).toHaveCount(0);
    await expect(page.locator('h1'), path).toBeVisible();
  }

  // Light -> Dark theme toggle on the landing page
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('goal_organogram_theme', 'light'));
  await page.reload();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(247, 247, 243)');
  await page.locator('[data-theme-toggle]').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(9, 10, 13)');
  // Ensure navbar theme icon stays high-contrast in dark mode
  await expect(page.locator('[data-theme-toggle]')).toHaveCSS('color', 'rgb(245, 246, 250)');

  // Stacking showcase cards, connected 3-step flow, FAQ accordion, and Cookie Preferences modal
  await expect(page.locator('[data-stack-card]')).toHaveCount(4);
  await expect(page.locator('#pillar-panel-app')).toBeVisible();
  await expect(page.locator('#pillar-panel-mcp')).toBeVisible();
  await expect(page.locator('#pillar-panel-cli')).toBeVisible();
  await page.getByRole('button', { name: /Do I need an account/ }).click();
  await expect(page.locator('#faq-1')).toBeVisible();
  await page.getByRole('button', { name: 'Cookie Preferences' }).click();
  await expect(page.locator('#cookie-modal')).toBeVisible();
  await page.getByRole('button', { name: 'Reject non-essential' }).click();
  await expect(page.locator('#cookie-modal')).toBeHidden();
  expect(errors).toEqual([]);
});

test('localized static pages serve native HTML, hreflang alternates, and RTL for Arabic', async ({ page, request }) => {
  const es = await request.get('/es/');
  expect(es.status()).toBe(200);
  const esHtml = await es.text();
  expect(esHtml).toContain('<html lang="es" dir="ltr" data-static-locale="es">');
  expect(esHtml).toContain('<link rel="canonical" href="https://www.goaal.app/es/">');
  expect(esHtml).toContain('<link rel="alternate" hreflang="x-default" href="https://www.goaal.app/">');
  expect(esHtml).toContain('<link rel="alternate" hreflang="ja" href="https://www.goaal.app/ja/">');
  expect(esHtml).toContain('Todo objetivo empieza con una tarea.');
  expect(esHtml).toContain('href="/es/templates/"');

  const ar = await request.get('/ar/agents/');
  expect(ar.status()).toBe(200);
  const arHtml = await ar.text();
  expect(arHtml).toContain('<html lang="ar" dir="rtl" data-static-locale="ar">');
  expect(arHtml).toContain('<link rel="canonical" href="https://www.goaal.app/ar/agents/">');

  // Switching language on a static localized page navigates to the target locale URL.
  await page.goto('/es/templates/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await page.locator('[data-locale-toggle]').click();
  await page.locator('[data-locale-code="fr"]').click();
  await page.waitForURL('**/fr/templates/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});
