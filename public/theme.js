// Runs before styles paint, including when the installed app loads offline.
(() => {
  const key = 'goal_organogram_theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = null;
  try { preference = localStorage.getItem(key); } catch { /* Use the system theme. */ }

  function apply() {
    const dark = preference === 'dark' || (preference !== 'light' && system.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f172a' : '#4f46e5');
    const button = document.getElementById('btn-theme');
    if (button) {
      button.setAttribute('aria-pressed', String(dark));
      button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
      document.getElementById('theme-label').textContent = dark ? 'Light mode' : 'Dark mode';
    }
  }

  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('btn-theme')?.addEventListener('click', () => {
      preference = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      try { localStorage.setItem(key, preference); } catch { /* Keep the choice for this visit. */ }
      apply();
    });
  });
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      preference = event.newValue;
      apply();
    }
  });
})();
