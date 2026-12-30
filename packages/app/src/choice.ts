// What someone chose in this browser: the language and the theme. The website has its own address, so it has its own
// storage. A link between the two carries each choice and when it was made, and the newest one wins: see theme.ts here,
// and lang.js and site.js in packages/website/public/brand.
export const LANGUAGE = 'goaal_locale';
export const THEME = 'goal_organogram_theme';

export function saveChoice(item: string, value: string): void {
  localStorage.setItem(item, value);
  localStorage.setItem(`${item}_at`, String(Date.now()));
}

// For the end of a link: lang=fr.1767100000000&theme=dark.1767100000000. Empty when nothing was chosen.
export function chosenHere(): string {
  const chosen = new URLSearchParams();
  try {
    for (const [name, item] of [['lang', LANGUAGE], ['theme', THEME]]) {
      const value = localStorage.getItem(item);
      const at = localStorage.getItem(`${item}_at`);
      if (value) chosen.set(name, at ? `${value}.${at}` : value);
    }
  } catch { /* storage is off */ }
  return chosen.toString();
}
