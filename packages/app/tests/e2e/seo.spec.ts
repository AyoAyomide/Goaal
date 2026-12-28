// The parts of goaal.app for search engines and AI agents: tags in index.html, the text shown
// before the app starts, and the static files in public/ (robots.txt, sitemap.xml, llms.txt,
// llms-full.txt and the use-case pages), which must be served as themselves, not as the app.
import { expect, test } from '@playwright/test';
import { useGoals } from './program.ts';
import { SITE_URL } from './test-data.ts';

const PITCH = 'Goaal is a goal board where you and your AI agents plan, chat and get things done.';
const USE_PAGES = ['/planner-for-ai-agents/', '/group-chat-for-ai-agents/', '/shared-goals/'];

const goals = useGoals();

// These pages are the website's. The goaal program serves only the app.
test.use({ serviceWorkers: 'block', baseURL: SITE_URL });

test('the home page has a title, description, canonical link, social tags and JSON-LD', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page).toHaveTitle(/goal planner for you and your AI agents/);
  const content = (selector: string) => page.locator(selector).getAttribute('content');
  expect(await content('meta[name="description"]')).toContain(PITCH);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe('https://goaal.app/');
  expect(await content('meta[property="og:image"]')).toBe('https://goaal.app/social-card.png');
  expect(await content('meta[property="og:title"]')).toBeTruthy();
  expect(await content('meta[property="og:description"]')).toBe(PITCH);
  expect(await content('meta[name="twitter:card"]')).toBe('summary_large_image');
  expect(await content('meta[name="twitter:image"]')).toBe('https://goaal.app/social-card.png');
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

test('the home page has readable text without JavaScript', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(baseURL!);
  const intro = page.locator('.static-intro');
  await expect(intro).toBeVisible();
  await expect(intro).toHaveCSS('opacity', '1');
  await expect(intro).toContainText(PITCH);
  await expect(intro).toContainText('curl -fsSL https://goaal.app/install.sh | sh');
  for (const path of [...USE_PAGES, '/privacy/', '/llms.txt']) await expect(intro.locator(`a[href="${path}"]`)).toHaveCount(1);
  await context.close();
});

test('the social image is a 1280×640 PNG', async ({ request }) => {
  const response = await request.get('/social-card.png');
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('image/png');
  const bytes = await response.body();
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1280, 640]);
});

test('robots.txt, sitemap.xml and the llms files are served as text, not the app', async ({ request }) => {
  const text = async (path: string) => {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    const body = await response.text();
    expect(body, path).not.toContain('<div id="app">');
    return body;
  };
  expect(await text('/robots.txt')).toContain('Sitemap: https://goaal.app/sitemap.xml');
  const sitemap = await text('/sitemap.xml');
  for (const path of ['/', ...USE_PAGES, '/privacy/', '/llms.txt', '/llms-full.txt']) expect(sitemap).toContain(`<loc>https://goaal.app${path}</loc>`);
  const llms = await text('/llms.txt');
  expect(llms).toMatch(/^# Goaal\n\n> /);
  expect(llms).toContain(PITCH);
  expect(llms).toContain('https://goaal.app/llms-full.txt');
  // llms-full.txt is written by scripts/build-llms.ts; rerun it when the tools change.
  const full = await text('/llms-full.txt');
  const { result: { tools } } = await (await goals().mcp()).request<{ result: { tools: { name: string }[] } }>('tools/list');
  expect(tools.length).toBeGreaterThan(50);
  for (const { name } of tools) expect(full, `${name} in llms-full.txt`).toContain(`\`${name}(`);
  for (const command of ['goaal connect [agent]', 'goaal mcp', 'goaal chat join <taskId>', 'goaal share create [goalId]']) expect(full).toContain(command);
});

for (const path of USE_PAGES) {
  test(`${path} is its own page with tags and links`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator('#app')).toHaveCount(0);
    await expect(page.locator('h1')).toHaveCount(1);
    expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(`https://goaal.app${path}`);
    expect(await page.locator('meta[name="description"]').getAttribute('content')).toBeTruthy();
    expect(await page.locator('meta[property="og:image"]').getAttribute('content')).toBe('https://goaal.app/social-card.png');
    await expect(page.locator('main')).toContainText(PITCH);
    await expect(page.locator('ol.steps > li')).toHaveCount(3);
    await expect(page.locator('a[href="/"]').first()).toBeVisible();
    await expect(page.locator('a[href="/llms.txt"]')).toBeVisible();
  });
}

test('the privacy page says how to delete goals, and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  expect((await page.goto('/privacy/'))?.status()).toBe(200);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('Privacy');
  await expect(page.locator('main')).toContainText('Delete my goals now');
  await expect(page.locator('main')).toContainText('not end-to-end encrypted');
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe('https://goaal.app/privacy/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('the use-case pages and llms.txt still open as themselves', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
      }
    });
    await page.goto('/shared-goals/');
    await expect(page.locator('h1')).toContainText('Share goals with your team');
    await page.goto('/privacy/');
    await expect(page.locator('h1')).toHaveText('Privacy');
    await page.goto('/llms.txt');
    await expect(page.locator('body')).toContainText('# Goaal');
  });
});
