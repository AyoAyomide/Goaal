// Lightweight reactive localization with English fallback and lazy-loaded locale catalogs.
import { reactive, ref } from 'vue';
import en from './locales/en.ts';
import type { MessageKey, Messages } from './locales/en.ts';

export type { MessageKey, Messages };

export const SUPPORTED_LOCALES = ['en', 'es', 'zh-CN', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'hi', 'ar', 'id', 'ru', 'it', 'tr'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export interface LocaleOption {
  code: Locale;
  label: string;
  dir: 'ltr' | 'rtl';
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'es', label: 'Español', dir: 'ltr' },
  { code: 'zh-CN', label: '简体中文', dir: 'ltr' },
  { code: 'de', label: 'Deutsch', dir: 'ltr' },
  { code: 'fr', label: 'Français', dir: 'ltr' },
  { code: 'pt-BR', label: 'Português (Brasil)', dir: 'ltr' },
  { code: 'ja', label: '日本語', dir: 'ltr' },
  { code: 'ko', label: '한국어', dir: 'ltr' },
  { code: 'hi', label: 'हिन्दी', dir: 'ltr' },
  { code: 'ar', label: 'العربية', dir: 'rtl' },
  { code: 'id', label: 'Bahasa Indonesia', dir: 'ltr' },
  { code: 'ru', label: 'Русский', dir: 'ltr' },
  { code: 'it', label: 'Italiano', dir: 'ltr' },
  { code: 'tr', label: 'Türkçe', dir: 'ltr' },
];

const STORAGE_KEY = 'goaal_locale';

const LOADERS: Record<Exclude<Locale, 'en'>, () => Promise<{ default: Messages }>> = {
  es: () => import('./locales/es.ts'),
  'zh-CN': () => import('./locales/zh-CN.ts'),
  de: () => import('./locales/de.ts'),
  fr: () => import('./locales/fr.ts'),
  'pt-BR': () => import('./locales/pt-BR.ts'),
  ja: () => import('./locales/ja.ts'),
  ko: () => import('./locales/ko.ts'),
  hi: () => import('./locales/hi.ts'),
  ar: () => import('./locales/ar.ts'),
  id: () => import('./locales/id.ts'),
  ru: () => import('./locales/ru.ts'),
  it: () => import('./locales/it.ts'),
  tr: () => import('./locales/tr.ts'),
};

export function matchLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  for (const code of SUPPORTED_LOCALES) {
    if (code.toLowerCase() === lower) return code;
  }
  const base = lower.split('-')[0];
  if (base === 'zh') return 'zh-CN';
  if (base === 'pt') return 'pt-BR';
  for (const code of SUPPORTED_LOCALES) {
    if (code.toLowerCase() === base) return code;
  }
  return null;
}

export function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'en';
  const candidates = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const item of candidates) {
    const matched = matchLocale(item);
    if (matched) return matched;
  }
  return 'en';
}

function readSavedLocale(): Locale | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return matchLocale(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function applyDocumentLocale(code: Locale): void {
  if (typeof document === 'undefined') return;
  const option = LOCALE_OPTIONS.find(item => item.code === code);
  document.documentElement.lang = code;
  document.documentElement.dir = option?.dir ?? 'ltr';
}

const initial = readSavedLocale() ?? detectBrowserLocale();
export const locale = ref<Locale>(initial);
const catalogs = reactive<Partial<Record<Locale, Messages>>>({ en });

async function ensureCatalog(code: Locale): Promise<void> {
  if (code === 'en' || catalogs[code]) return;
  const mod = await LOADERS[code]();
  catalogs[code] = mod.default;
}

export async function setLocale(code: Locale): Promise<void> {
  await ensureCatalog(code);
  locale.value = code;
  applyDocumentLocale(code);
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* ignore storage errors */ }
  }
}

export function initLocale(): void {
  applyDocumentLocale(locale.value);
  if (locale.value !== 'en') {
    void ensureCatalog(locale.value);
  }
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const active = catalogs[locale.value];
  let text = (active && active[key]) || en[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

export function formatDate(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat(locale.value, options).format(date);
}
