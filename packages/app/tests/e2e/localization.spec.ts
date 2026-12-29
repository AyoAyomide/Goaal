import { expect, test } from '@playwright/test';
import en from '../../src/i18n/locales/en.ts';
import es from '../../src/i18n/locales/es.ts';
import zhCN from '../../src/i18n/locales/zh-CN.ts';
import de from '../../src/i18n/locales/de.ts';
import fr from '../../src/i18n/locales/fr.ts';
import ptBR from '../../src/i18n/locales/pt-BR.ts';
import ja from '../../src/i18n/locales/ja.ts';
import ko from '../../src/i18n/locales/ko.ts';
import hi from '../../src/i18n/locales/hi.ts';
import ar from '../../src/i18n/locales/ar.ts';
import id from '../../src/i18n/locales/id.ts';
import ru from '../../src/i18n/locales/ru.ts';
import it from '../../src/i18n/locales/it.ts';
import tr from '../../src/i18n/locales/tr.ts';

const ALL_LOCALES = { es, 'zh-CN': zhCN, de, fr, 'pt-BR': ptBR, ja, ko, hi, ar, id, ru, it, tr };

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1]!).sort();

test('every locale catalog has all English keys, non-empty values, and matching placeholders', () => {
  const enKeys = Object.keys(en).sort();
  for (const [code, catalog] of Object.entries(ALL_LOCALES)) {
    expect(Object.keys(catalog).sort(), `${code} keys`).toEqual(enKeys);
    for (const key of enKeys) {
      const value = catalog[key as keyof typeof en];
      expect(value.trim().length, `${code}.${key} non-empty`).toBeGreaterThan(0);
      expect(placeholders(value), `${code}.${key} placeholders`).toEqual(
        placeholders(en[key as keyof typeof en]),
      );
    }
  }
});

test('switching language in Settings translates the UI and persists across reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');

  await page.getByLabel('More options', { exact: true }).click();
  await page.locator('#btn-settings').click();

  const select = page.locator('#language-select');
  await expect(select).toBeVisible();
  await expect(select).toHaveValue('en');

  // Switch to Spanish and verify immediate UI update.
  await select.selectOption('es');
  await expect(page.locator('#settings-modal-title')).toHaveText('Ajustes');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');

  // Persists across reload.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await page.getByLabel('Más opciones', { exact: true }).click();
  await expect(page.locator('#btn-manual')).toContainText('Manual');
  await page.locator('#btn-manual').click();
  await expect(page.getByRole('heading', { name: 'Objetivos', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  // Switch to Japanese, then Arabic (RTL), then back to English (LTR).
  await page.getByLabel('Más opciones', { exact: true }).click();
  await page.locator('#btn-settings').click();
  await page.locator('#language-select').selectOption('ja');
  await expect(page.locator('#settings-modal-title')).toHaveText('設定');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  await page.locator('#language-select').selectOption('ar');
  await expect(page.locator('#settings-modal-title')).toHaveText('الإعدادات');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.locator('#language-select').selectOption('en');
  await expect(page.locator('#settings-modal-title')).toHaveText('Settings');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});
