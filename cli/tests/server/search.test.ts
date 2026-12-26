import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import { searchTasks } from '../../../app/src/search.ts';
import { STORED_CONTENT_NOTICE } from '../../../app/src/content-notice.ts';
import type { Workspace } from '../../../app/src/types.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../bin/goaal.ts', import.meta.url));
const mcpPath = fileURLToPath(new URL('../../server/mcp.ts', import.meta.url));

interface Found { goal: string; tabId: string; shortId: string; nodeId: string; title: string; path: string[]; completed: boolean; match: string; snippet?: string }
interface SearchOutput { query: string; results: Found[] }

const workspace: Workspace = { tabs: [
  { id: 'tab_home', tree: { id: 'home', shortId: 'id_1', title: 'Move home', children: [
    { id: 'pack', shortId: 'id_2', title: 'Pack boxes', children: [
      { id: 'books', shortId: 'id_3', title: 'Books', notes: '- [ ] Ask for **packing** tape\n- [x] Buy boxes', completed: true },
    ] },
    { id: 'id12', shortId: 'id_12', title: 'Book the movers' },
  ] } },
  { id: 'tab_trip', tree: { id: 'trip', shortId: 'id_4', title: 'Trip', children: [
    { id: 'passport', shortId: 'id_5', title: 'Renew passport', notes: 'Bring the old one. Mentions id_12 too.' },
  ] } },
] };

test('search matches titles, notes and short IDs in every goal, best first', () => {
  const titles = (query: string) => searchTasks(workspace, query).map(result => result.title);
  // Title matches come before notes matches, in goal and map order.
  assert.deepEqual(titles('pack'), ['Pack boxes', 'Books']);
  // Case is ignored, and every word must match.
  assert.deepEqual(titles('BOOK movers'), ['Book the movers']);
  assert.deepEqual(titles('passport old'), ['Renew passport']);
  assert.deepEqual(titles('nothing here'), []);
  assert.deepEqual(titles('   '), []);
  // The exact short ID comes first, even when other notes mention it.
  assert.deepEqual(titles('ID_12'), ['Book the movers', 'Renew passport']);

  const [books] = searchTasks(workspace, 'tape');
  assert.deepEqual(books, {
    tabId: 'tab_home', goal: 'Move home', nodeId: 'books', shortId: 'id_3', title: 'Books', path: ['Pack boxes'],
    completed: true, state: 'complete', match: 'notes', snippet: 'Ask for **packing** tape',
  });
  assert.deepEqual(searchTasks(workspace, 'move')[0].path, []);
  assert.equal(searchTasks(workspace, 'o', { limit: 2 }).length, 2);
});

test('goaal search and the search_tasks MCP tool find tasks across goals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-search-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async <T = unknown>(...args: string[]): Promise<T> => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout) as T;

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
    await assert.rejects(exec(process.execPath, [cliPath, 'search', 'a', '--limit', limit], { env }), /--limit must be a whole number from 1 to 200\./);
  }
  assert.deepEqual((await cli<SearchOutput>('search', 'nothing')).results, []);
  await assert.rejects(exec(process.execPath, [cliPath, 'search'], { env }), /missing required argument 'words'/);

  await createWorkspaceRepository(directory).enableSharedIds(trip.tabId);
  const client = new Client({ name: 'goaal-search-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath], env, stderr: 'pipe', cwd: tmpdir() }));
  const tool = (await client.listTools()).tools.find(item => item.name === 'search_tasks');
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const called = await client.callTool({ name: 'search_tasks', arguments: { query: 'passport' } });
  assert.equal(called.isError, undefined);
  const output = called.structuredContent as unknown as SearchOutput;
  assert.equal(output.results.length, 1);
  assert.equal(output.results[0].goal, 'Trip');
  assert.equal(output.results[0].tabId, trip.tabId);
  assert.equal(output.results[0].completed, false);
  const ref = output.results[0].shortId;
  assert.match(ref, /^gl_[a-z]{3}\d+$/);
  const bySharedId = await client.callTool({ name: 'search_tasks', arguments: { query: ref.toLowerCase() } });
  const hit = (bySharedId.structuredContent as unknown as SearchOutput).results[0];
  assert.equal(hit.match, 'id');
  assert.equal(hit.nodeId, output.results[0].nodeId);
  const toggled = await client.callTool({ name: 'toggle_task', arguments: { nodeId: ref, completed: true } });
  const updated = toggled.structuredContent as Pick<Found, 'shortId' | 'completed'>;
  assert.equal(updated.shortId, ref);
  assert.equal(updated.completed, true);
  // Titles and notes are stored content, so agents are told to treat them as data.
  assert.equal((called.content as { text: string }[])[0].text, STORED_CONTENT_NOTICE);
  assert.equal((await client.callTool({ name: 'search_tasks', arguments: { query: '' } })).isError, true);
});
