// www.goaal.app showed the app before, and browsers saved it to work offline. The website doesn't do that. This takes
// the place of the app's own sw.js: it removes the saved copy and itself, then opens the page again.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) await caches.delete(name);
  await self.registration.unregister();
  for (const page of await self.clients.matchAll({ type: 'window' })) await page.navigate(page.url).catch(() => {});
})()));
