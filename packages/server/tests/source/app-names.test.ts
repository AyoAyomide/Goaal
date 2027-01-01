// The name of an app, which is also what its limits go by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readClient } from '../../src/shared/app-request.ts';

test('two names of apps that look the same are the same', () => {
  const nameOf = (name: string) => readClient({ name, redirects: ['https://chat.test/back'] })!.name;
  for (const name of ['Chat\u200b', 'Ch\u00adat', 'Chat\ufe0f', '\uff23hat', 'Chat\u3164', ' Chat \u202e']) assert.equal(nameOf(name), 'Chat', JSON.stringify(name));
  assert.equal(nameOf('\u200b'), 'An app');
});
