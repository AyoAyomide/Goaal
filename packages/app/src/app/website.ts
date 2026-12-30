// Goaal's website: the landing page, privacy and terms. Its code is in packages/website.
import { locale } from '../i18n/index.ts';
import { state } from './store.ts';

const WEBSITE = 'https://www.goaal.app/';

// Browsers save the language and the theme for one address, so the link carries what someone chose here. It goes
// after the #, which is never sent to a server. src/theme.ts reads it.
export function websiteLink(page: '' | 'privacy/' | 'terms/' = ''): string {
  void [locale.value, state.ui.theme]; // Make the link again when one of them changes.
  const chosen = new URLSearchParams();
  try {
    for (const [name, item] of [['lang', 'goaal_locale'], ['theme', 'goal_organogram_theme']]) {
      const value = localStorage.getItem(item);
      if (value) chosen.set(name, value);
    }
  } catch { /* storage is off */ }
  return WEBSITE + page + (chosen.size ? `#${chosen}` : '');
}
