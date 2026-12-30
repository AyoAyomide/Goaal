// The language menu of the website's pages (public/brand/lang.js), and its translations in public/brand/lang/.
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { SITE_URL } from './test-data.ts';

const PAGES = ['/overview/', '/templates/', '/agents/', '/install/', '/terms/', '/privacy/'];
const LANGUAGES = ['es', 'zh-CN', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'hi', 'ar', 'id', 'ru', 'it', 'tr'];
const BRAND = new URL('../../public/brand/', import.meta.url);
const catalog = (code: string) => JSON.parse(readFileSync(new URL(`lang/${code}.json`, BRAND), 'utf8')) as Record<string, string>;

declare global {
  interface Window { goaalLanguage: { keys(): string[] } }
}

test.use({ serviceWorkers: 'block', baseURL: SITE_URL, locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

const choose = async (page: Page, name: string, code: string) => {
  await page.locator('[data-locale-toggle]').click();
  await page.locator(`[data-locale-code="${code}"]`).filter({ hasText: name }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', code);
};

test('every text of the pages has a translation in every language', async ({ page }) => {
  const english = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    for (const key of await page.evaluate(() => window.goaalLanguage.keys())) english.add(key);
  }
  // Text that the script writes while the pages are open.
  const script = readFileSync(new URL('site.js', BRAND), 'utf8');
  const calls = [...script.matchAll(/(?:say|label)\((.*)\);/g), ...script.matchAll(/workText: ('[^']+')/g)].map(match => match[1]);
  for (const [, text] of calls.join('\n').matchAll(/'([^']+)'/g)) if (text !== 'aria-label') english.add(text);
  expect(english.size).toBeGreaterThan(300);

  const marks = (text: string) => [...text.matchAll(/<\/?\d+\/?>|\{\w+\}/g)].map(match => match[0]).sort();
  for (const code of LANGUAGES) {
    expect(existsSync(new URL(`lang/${code}.json`, BRAND)), code).toBe(true);
    const texts = catalog(code);
    expect([...english].filter(key => !texts[key]?.trim()), `${code}: not translated`).toEqual([]);
    expect(Object.keys(texts).filter(key => !english.has(key)), `${code}: not used anymore`).toEqual([]);
    for (const [key, text] of Object.entries(texts)) {
      expect(marks(text), `${code}: ${key}`).toEqual(marks(key));
      expect(text, `${code}: ${key}`).not.toContain('—');
    }
  }
});

test('the language menu translates the page, keeps its links, and is remembered', async ({ page }) => {
  await page.goto('/overview/');
  const english = await page.locator('main').innerText();
  const links = await page.locator('main a').evaluateAll(all => all.map(link => link.getAttribute('href')).sort());
  const fr = catalog('fr');

  await choose(page, 'Français', 'fr');
  await expect(page.locator('h1')).toHaveText(fr['Every goal starts with a task.']);
  await expect(page).toHaveTitle(fr['Goaal | Every goal starts with a task.']);
  await expect(page.locator('[data-locale-toggle]')).toHaveAttribute('aria-label', fr['Language']);
  await expect(page.locator('[data-locale-code="fr"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.locator('main a').evaluateAll(all => all.map(link => link.getAttribute('href')).sort())).toEqual(links);
  // Commands stay as they are, and so do buttons that the script changes.
  await expect(page.locator('#cli-tab-macos .setup-cmd code')).toHaveText('curl -fsSL https://goaal.app/install.sh | sh');
  await page.locator('.faq-trigger').first().click();
  await expect(page.locator('#faq-1')).toHaveText(/^Non/);
  // A task that is ticked stays ticked.
  const card = page.locator('#hero-demo .tree-node-btn').nth(1);
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/agents/');
  await expect(page.locator('h1')).toHaveText(fr['One shared map for Claude, ChatGPT, Grok Build, and Codex']);
  await page.goto('/overview/');
  await expect(page.locator('h1')).toHaveText(fr['Every goal starts with a task.']);
  await choose(page, 'English', 'en');
  expect(await page.locator('main').innerText()).toBe(english);
});

test('Arabic is read from right to left, and "Open App" fits a small phone in every language', async ({ page }) => {
  test.slow(); // 14 languages, 6 pages each
  await page.setViewportSize({ width: 320, height: 640 });
  for (const code of ['en', ...LANGUAGES]) {
    await page.goto('/overview/');
    await page.evaluate(value => localStorage.setItem('goaal_locale', value), code);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('lang', code);
      await expect(page.locator('body')).toHaveCSS('direction', code === 'ar' ? 'rtl' : 'ltr');
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${code} ${path}`).toBeLessThanOrEqual(320);
    }
    const [open, brand] = await page.evaluate(() => ['.nav-actions .btn-ink', '.site-nav .brand-link'].map(selector => {
      const { left, right } = document.querySelector(selector)!.getBoundingClientRect();
      return { left, right };
    }));
    const [first, last] = code === 'ar' ? [open, brand] : [brand, open];
    expect(first.left, code).toBeGreaterThanOrEqual(8);
    expect(last.right, code).toBeLessThanOrEqual(312);
    expect(first.right, code).toBeLessThan(last.left);
  }
});

test.describe('for a visitor with another language', () => {
  test.use({ locale: 'de-AT' });
  test("the pages open in the browser's language, as the app does", async ({ page }) => {
    await page.goto('/templates/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('h1')).toHaveText(catalog('de')['Start from a template in one click']);
    expect(await page.evaluate(() => localStorage.getItem('goaal_locale'))).toBeNull();
  });
});
