// Runs before styles paint, including when the installed app loads offline. Vite compiles
// this file to /theme.js, a plain script the page loads ahead of the app (see the
// themeScript plugin in vite.config.ts). The theme toggle itself lives in the app
// (src/app/store.ts: toggleTheme), which uses the same storage key and rules.
(() => {
  const key = 'goal_organogram_theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let preference: string | null = null;
  try { preference = localStorage.getItem(key); } catch { /* Use the system theme. */ }

  function apply(): void {
    const dark = preference === 'dark' || (preference !== 'light' && system.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#171717' : '#4f46e5');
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
