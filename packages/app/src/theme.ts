// Runs before styles paint, including when the installed app loads offline. Vite compiles
// this file to /theme.js, a plain script the page loads ahead of the app (see the
// themeScript plugin in vite.config.ts). The theme toggle itself lives in the app
// (src/app/store.ts: toggleTheme), which uses the same storage key and rules.
// The website uses this script too: packages/website/build.ts.
(() => {
  const key = 'goal_organogram_theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  // The app and the website have their own address, so each has its own storage. A link between them carries what
  // someone chose and when: #lang=fr.1767100000000&theme=dark.1767100000000. The newest choice wins. See src/choice.ts,
  // and carry() in packages/website/public/brand/site.js.
  if (/^#(?=.)(lang=[\w-]{2,8}(\.\d{1,15})?)?(&?theme=(light|dark)(\.\d{1,15})?)?$/.test(location.hash)) {
    const chosen = new URLSearchParams(location.hash.slice(1));
    try {
      for (const [name, item] of [['lang', 'goaal_locale'], ['theme', key]]) {
        const [value, time] = (chosen.get(name) ?? '').split('.');
        if (!value) continue;
        // A link can't claim a time that is still to come, or no later choice could win from it.
        const at = Math.min(Number(time) || 0, Date.now());
        if (localStorage.getItem(item) && at <= (Number(localStorage.getItem(`${item}_at`)) || 0)) continue;
        localStorage.setItem(item, value);
        localStorage.setItem(`${item}_at`, String(at));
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
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#090A0D' : '#059669');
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
