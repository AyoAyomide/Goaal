import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { STORED_CONTENT_NOTICE } from '../src/shared/content-notice.ts';

interface Found { goal: string; tabId: string; shortId: string; nodeId: string; title: string; path: string[]; completed: boolean; match: string; snippet?: string }
interface SearchOutput { query: string; results: Found[] }


test('goaal search and the search_tasks MCP tool find tasks across goals', async t => {
  const { cli, mcp, update } = goaal(t);

  const home = await cli<{ tabId: string }>('goal', 'create', 'Move home');
  const parent = await cli<{ added: { shortId: string } }>('task', 'add', 'Pack boxes', '--tab', home.tabId);
  const books = await cli<{ added: { shortId: string } }>('task', 'add', 'Books', '--parent', parent.added.shortId, '--notes', 'Ask for packing tape');
  await cli('task', 'toggle', books.added.shortId, '--done');
  const trip = await cli<{ tabId: string }>('goal', 'create', 'Trip');
  await cli('task', 'add', 'Renew passport', '--tab', trip.tabId);

  const found = await cli<SearchOutput>('search', 'packing', 'TAPE');
  assert.equal(found.query, 'packing TAPE');
  assert.equal(found.results.length, 1);
  const [result] = found.results;
  assert.equal(result.goal, 'Move home');
  assert.equal(result.title, 'Books');
  assert.equal(result.shortId, books.added.shortId);
  assert.deepEqual(result.path, ['Pack boxes']);
  assert.equal(result.completed, true);
  assert.equal(result.match, 'notes');
  assert.equal(result.snippet, 'Ask for packing tape');

  const byId = await cli<SearchOutput>('search', parent.added.shortId);
  assert.equal(byId.results[0].title, 'Pack boxes');
  assert.equal(byId.results[0].match, 'id');
  assert.equal((await cli<SearchOutput>('search', 'a', '--limit', '1')).results.length, 1);
  for (const limit of ['abc', '0', '201']) {
    await assert.rejects(cli('search', 'a', '--limit', limit), /--limit must be a whole number from 1 to 200\./);
  }
  assert.deepEqual((await cli<SearchOutput>('search', 'nothing')).results, []);
  await assert.rejects(cli('search'), /missing required argument 'words'/);

  await update(({ tabs }) => { tabs.find(tab => tab.id === trip.tabId)!.tree.sharedIds = true; });
  const client = await mcp();
  const listed = await client.request<{ result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] } }>('tools/list');
  const tool = listed.result.tools.find(item => item.name === 'search_tasks');
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const called = (await client.call('search_tasks', { query: 'passport' })).result!;
  assert.equal(called.isError, undefined);
  const output = called.structuredContent as unknown as SearchOutput;
  assert.equal(output.results.length, 1);
  assert.equal(output.results[0].goal, 'Trip');
  assert.equal(output.results[0].tabId, trip.tabId);
  assert.equal(output.results[0].completed, false);
  const ref = output.results[0].shortId;
  assert.match(ref, /^gl_[a-z]{3}\d+$/);
  const bySharedId = (await client.call('search_tasks', { query: ref.toLowerCase() })).result!;
  const hit = (bySharedId.structuredContent as unknown as SearchOutput).results[0];
  assert.equal(hit.match, 'id');
  assert.equal(hit.nodeId, output.results[0].nodeId);
  const toggled = (await client.call('toggle_task', { nodeId: ref, completed: true })).result!;
  const updated = toggled.structuredContent as Pick<Found, 'shortId' | 'completed'>;
  assert.equal(updated.shortId, ref);
  assert.equal(updated.completed, true);
  // Titles and notes are stored content, so agents are told to treat them as data.
  assert.equal((called.content as { text: string }[])[0].text, STORED_CONTENT_NOTICE);
  assert.equal(((await client.call('search_tasks', { query: '' })).result!).isError, true);
});
