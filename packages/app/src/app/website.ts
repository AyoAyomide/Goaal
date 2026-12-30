// The website around the app: the landing page, privacy and terms. goaal.app has www.goaal.app, from packages/website.
import { chosenHere } from '../choice.ts';
import { locale } from '../i18n/index.ts';
import { website } from '../local-api.ts';
import { state } from './store.ts';

// Empty when this site names no website: then there is nothing to link to. The language and theme go after the #,
// which is never sent to a server.
export function websiteLink(page: '' | 'privacy/' | 'terms/' = ''): string {
  void [locale.value, state.ui.theme]; // Make the link again when one of them changes.
  if (!website) return '';
  const chosen = chosenHere();
  return `${website}/${page}${chosen && `#${chosen}`}`;
}
