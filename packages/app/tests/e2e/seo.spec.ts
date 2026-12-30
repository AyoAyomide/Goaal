// The parts of goaal.app for search engines and AI agents: tags in index.html, the text shown
// before the app starts, and the static files in public/ (robots.txt, sitemap.xml, llms.txt,
// llms-full.txt and the use-case pages), which must be served as themselves, not as the app.
import { expect, test } from '@playwright/test';
import { useGoals } from './program.ts';
import { SITE_URL } from './test-data.ts';

const PITCH = 'Goaal is a goal board where you and your AI agents plan, chat and get things done.';
const USE_PAGES = ['/overview/', '/templates/', '/agents/', '/install/', '/terms/'];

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

test('robots.txt, sitemap.xml, _redirects and the llms files are served as text, not the app', async ({ request }) => {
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
  const redirects = await text('/_redirects');
  expect(redirects).toContain('/planner-for-ai-agents/ /overview/ 301');
  expect(redirects).toContain('/group-chat-for-ai-agents/ /agents/ 301');
  expect(redirects).toContain('/shared-goals/ /overview/#trust 301');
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

test('the overview page renders all brand sections, interactive demo, and JSON-LD, and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  expect((await page.goto('/overview/'))?.status()).toBe(200);
  await expect(page.locator('#app')).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('Every goal starts with a task.');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://goaal.app/overview/');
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
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe('https://goaal.app/privacy/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('all brand pages render cleanly in Light and Dark modes with interactive controls', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

  for (const path of ['/overview/', '/templates/', '/agents/', '/install/', '/terms/', '/privacy/']) {
    expect((await page.goto(path))?.status(), path).toBe(200);
    await expect(page.locator('#app'), path).toHaveCount(0);
    await expect(page.locator('h1'), path).toBeVisible();
  }

  // Light -> Dark theme toggle on /overview/
  await page.goto('/overview/');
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
