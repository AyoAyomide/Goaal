// Runs before styles paint, including when the installed app loads offline. Vite compiles
// this file to /theme.js, a plain script the page loads ahead of the app (see the
// themeScript plugin in vite.config.ts). The theme toggle itself lives in the app
// (src/app/store.ts: toggleTheme), which uses the same storage key and rules.
// The website uses this script too: packages/website/build.ts.
(() => {
  const key = 'goal_organogram_theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  // The app and the website have their own address, so each has its own storage. A link between them carries what
  // someone chose: #lang=fr&theme=dark. See src/app/website.ts, and carry() in packages/website/public/brand/site.js.
  if (/^#(?=.)(lang=[\w-]{2,8})?(&?theme=(light|dark))?$/.test(location.hash)) {
    const chosen = new URLSearchParams(location.hash.slice(1));
    try {
      for (const [name, item] of [['lang', 'goaal_locale'], ['theme', key]]) {
        const value = chosen.get(name);
        if (value) localStorage.setItem(item, value);
      }
    } catch { /* Without storage, the page opens as on a first visit. */ }
    history.replaceState(null, '', location.pathname + location.search);
  }
  let preference: string | null = null;
  try { preference = localStorage.getItem(key); } catch { /* Use the system theme. */ }

  function apply(): void {
    const dark = preference === 'dark' || (preference !== 'light' && system.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#11131A' : '#4F46E5');
  }

  apply();
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      preference = event.newValue;
      apply();
    }
  });
})();
