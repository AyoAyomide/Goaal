import { test, expect } from '@playwright/test';
import { mkdtemp, rm, cp, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { startPreview, stopPreview } from '../../../core/src/local/preview.ts';
import { createAppHandler, DIST_DIRECTORY } from '../../../core/src/local/app-server.ts';

test('a new build replaces an old offline cache while the app stays open', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-update-'));
  const site = join(directory, 'site');
  let handler: RequestListener | undefined;
  const server = createServer((req, res) => handler!(req, res));
  try {
    await cp(DIST_DIRECTORY, site, { recursive: true });
    const currentWorker = await readFile(join(site, 'sw.js'));
    // Model an older installed version that serves its own app shell offline.
    await writeFile(join(site, 'sw.js'), `
      self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
      self.addEventListener('fetch', event => {
        if (event.request.mode === 'navigate') event.respondWith(Promise.resolve(new Response('<h1>Old Goaal</h1>', { headers: { 'Content-Type': 'text/html' } })));
      });
    `);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    handler = createAppHandler({ directory, distDirectory: site, port });
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Old Goaal', exact: true })).toBeVisible();
    await writeFile(join(site, 'sw.js'), currentWorker);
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
    await rm(directory, { recursive: true, force: true });
  }
});

test('the detached preview renders the app and receives terminal changes', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-web-preview-'));
  const cliPath = fileURLToPath(new URL('../../../cli/bin/goaal.ts', import.meta.url));
  const exec = promisify(execFile);
  try {
    const { url } = await startPreview({ directory, port: 0 });
    await exec(process.execPath, [cliPath, '--data-dir', directory, 'goal', 'create', 'Preview goal']);
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
    await expect(page.locator('#nodes-layer')).toContainText('Preview goal');
    await page.evaluate(() => new Promise<void>(resolve => {
      window.goaalTicks = [];
      window.goaalEvents = new EventSource('/api/events');
      window.goaalEvents.addEventListener('tick', event => window.goaalTicks.push(JSON.parse((event as MessageEvent<string>).data)));
      window.goaalEvents.addEventListener('ready', () => resolve(), { once: true });
    }));
    await exec(process.execPath, [cliPath, '--data-dir', directory, 'task', 'add', 'Added from terminal']);
    await expect(page.locator('#nodes-layer')).toContainText('Added from terminal');
    await expect.poll(() => page.evaluate(() => window.goaalTicks.some(event => event.file === 'workspace.json'))).toBe(true);
    await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Added from preview"'));
    await expect.poll(async () => {
      const { stdout } = await exec(process.execPath, [cliPath, '--data-dir', directory, 'tree']);
      return stdout;
    }).toContain('Added from preview');
    await page.evaluate(() => window.goaalEvents.close());
  } finally {
    await stopPreview({ directory });
    await rm(directory, { recursive: true, force: true });
  }
});
