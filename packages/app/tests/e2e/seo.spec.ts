// goaal.app for search engines: tags in index.html, the text shown before the app starts, robots.txt, and the old
// addresses of the website's pages. The website itself is packages/website.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SITE_URL } from './test-data.ts';

const PITCH = 'Goaal is a goal board where you and your AI agents plan, chat and get things done.';
const PAGES = ['templates', 'agents', 'install', 'privacy', 'terms'];

// The built files as goaal.app serves them.
test.use({ serviceWorkers: 'block', baseURL: SITE_URL });

test('the home page has a title, description, canonical link, social tags and JSON-LD', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page).toHaveTitle(/goal planner for you and your AI agents/);
  const content = (selector: string) => page.locator(selector).getAttribute('content');
  expect(await content('meta[name="description"]')).toContain(PITCH);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe('https://goaal.app/');
  expect(await content('meta[property="og:image"]')).toBe('https://www.goaal.app/social-card.png');
  expect(await content('meta[property="og:title"]')).toBeTruthy();
  expect(await content('meta[property="og:description"]')).toBe(PITCH);
  expect(await content('meta[name="twitter:card"]')).toBe('summary_large_image');
  expect(await content('meta[name="twitter:image"]')).toBe('https://www.goaal.app/social-card.png');
  const data = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent() ?? '') as Record<string, unknown>;
  expect(data).toMatchObject({
    '@type': 'SoftwareApplication', name: 'Goaal', url: 'https://goaal.app/', operatingSystem: 'macOS, Windows, Linux',
    codeRepository: 'https://github.com/AyoAyomide/Goaal', offers: { price: '0' },
  });
  // The app replaces the crawler text once it starts.
  await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
  await expect(page.locator('.static-intro')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('robots.txt names the sitemap, and every old address goes to the website', async ({ request, baseURL }) => {
  const robots = await request.get('/robots.txt');
  expect(await robots.text()).toContain('Sitemap: https://www.goaal.app/sitemap.xml');
  // Cloudflare reads this file: packages/website/tests/pages.spec.ts opens each new address.
  const redirects = readFileSync(new URL('../../public/_redirects', import.meta.url), 'utf8').split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split(' '));
  const target = Object.fromEntries(redirects.map(([from, to, status]) => { expect(status, from).toBe('301'); return [from, to]; }));
  for (const page of PAGES) for (const from of [`/${page}`, `/${page}/`]) expect(target[from]).toBe(`https://www.goaal.app/${page}/`);
  for (const from of ['/overview', '/overview/', '/planner-for-ai-agents/']) expect(target[from]).toBe('https://www.goaal.app/');
  expect(target['/group-chat-for-ai-agents/']).toBe('https://www.goaal.app/agents/');
  expect(target['/shared-goals/']).toBe('https://www.goaal.app/#trust');
  for (const file of ['/llms.txt', '/llms-full.txt', '/sitemap.xml', '/social-card.png']) expect(target[file]).toBe(`https://www.goaal.app${file}`);
  // The installed app leaves these addresses to Cloudflare too.
  const worker = await (await request.get(`${baseURL}/sw.js`)).text();
  expect(worker).toContain('overview|templates|agents');
});

test('a link from the website brings the language and theme along, and the start card sends them back', async ({ page }) => {
  await page.goto('/#lang=fr&theme=dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.locator('html')).toHaveClass(/dark/);
  expect(new URL(page.url()).hash).toBe('');
  expect(await page.evaluate(() => [localStorage.getItem('goaal_locale'), localStorage.getItem('goal_organogram_theme')])).toEqual(['fr', 'dark']);
  // A template opens too, and nothing else is read from the address.
  await page.goto('/?template=family#theme=light');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  for (const other of ['#join=GOAAL-1&theme=dark', '#theme=blue', '#lang=<b>']) {
    await page.goto('about:blank');
    await page.goto(`/${other}`);
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem('goaal_locale'))).toBe('fr');
  }
});
