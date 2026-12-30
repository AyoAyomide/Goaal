// Goaal's own Workers are only at their own domains, never at a workers.dev address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const PACKAGES = resolve(import.meta.dirname, '../../../../packages');

test('every Worker keeps its workers.dev addresses off', () => {
  const checked: string[] = [];
  for (const folder of readdirSync(PACKAGES)) {
    const path = join(PACKAGES, folder, 'wrangler.jsonc');
    if (!existsSync(path)) continue;
    const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'));
    assert.equal(error, undefined, path);
    // The website is a Pages project, which doesn't have these settings.
    if (config.pages_build_output_dir) continue;
    // Without these lines, each deploy turns the addresses on again, whatever the dashboard says.
    for (const settings of [config, ...Object.values<Record<string, unknown>>(config.env ?? {})]) {
      if (settings === config || 'workers_dev' in settings) assert.equal(settings.workers_dev, false, `${folder}: workers_dev must be false`);
      if (settings === config || 'preview_urls' in settings) assert.equal(settings.preview_urls, false, `${folder}: preview_urls must be false`);
    }
    checked.push(folder);
  }
  assert.deepEqual(checked.sort(), ['app', 'auth', 'relay', 'server']);
});
