import { test, expect } from '@playwright/test';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { computer } from './program.ts';

test('a new build replaces an old offline cache while the app stays open', async ({ page }) => {
  const { one, end } = computer({ name: 'update' });
  // An older installed version that serves its own app shell offline.
  const oldWorker = `
    self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', event => {
      if (event.request.mode === 'navigate') event.respondWith(Promise.resolve(new Response('<h1>Old Goaal</h1>', { headers: { 'Content-Type': 'text/html' } })));
    });`;
  let updated = false;
  let target = '';
  // Passes everything on to goaal, except its service worker until the update.
  const server = createServer((req, res) => {
    if (!updated && req.url === '/sw.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' }).end(oldWorker); return; }
    const headers = { ...req.headers, host: new URL(target).host, ...(req.headers.origin ? { origin: target } : {}) };
    const passed = httpRequest(target + req.url, { method: req.method, headers }, answer => { res.writeHead(answer.statusCode!, answer.headers); answer.pipe(res); });
    passed.on('error', () => res.destroy());
    res.on('close', () => passed.destroy());
    req.pipe(passed);
  });
  try {
    target = await one.url();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Old Goaal', exact: true })).toBeVisible();
    updated = true;
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const changed = new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
      await registration!.update();
      await changed;
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
    await expect(page.locator('[data-node-attach]').first()).toBeVisible();
  } finally {
    await page.goto('about:blank');
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await end();
  }
});

test('the detached preview renders the app and receives terminal changes', async ({ page }) => {
  const { one, end } = computer({ name: 'web-preview' });
  try {
    const url = await one.url();
    await one.cli('goal', 'create', 'Preview goal');
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
    await expect(page.locator('#nodes-layer')).toContainText('Preview goal');
    await page.evaluate(() => new Promise<void>(resolve => {
      window.goaalTicks = [];
      window.goaalEvents = new EventSource('/api/events');
      window.goaalEvents.addEventListener('tick', event => window.goaalTicks.push(JSON.parse((event as MessageEvent<string>).data)));
      window.goaalEvents.addEventListener('ready', () => resolve(), { once: true });
    }));
    await one.cli('task', 'add', 'Added from terminal');
    await expect(page.locator('#nodes-layer')).toContainText('Added from terminal');
    await expect.poll(() => page.evaluate(() => window.goaalTicks.some(event => event.file === 'workspace.json'))).toBe(true);
    await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Added from preview"'));
    await expect.poll(() => one.cli<string>('tree')).toContain('Added from preview');
    await page.evaluate(() => window.goaalEvents.close());
  } finally {
    await end();
  }
});
