// The web app's sync against the real routes: it asks only for what changed, and ends up with exactly
// what the server has.
import { afterEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDelta, createWorkspaceSync, SYNC_KEY } from '../../src/workspace-sync.ts';
import { bindings } from '../../../server/src/routes/router.ts';
import { boardRoutes } from '../../../server/src/routes/routes.ts';
import { createEnv } from '../../../server/src/node/api.ts';
import { openOwnGoals } from '../../../server/src/node/own-goals.ts';
import type { GoalNode, Workspace } from '../../../server/src/shared/types.ts';

const tab = (id: string, title = id, more: Partial<GoalNode> = {}) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [], ...more } as GoalNode });
const titles = (workspace: Workspace) => workspace.tabs.map(({ tree }) => tree.title);
const globals = ['fetch', 'localStorage'] as const;
const real = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
afterEach(() => globals.forEach((name, index) => { if (real[index]) Object.defineProperty(globalThis, name, real[index]); else Reflect.deleteProperty(globalThis, name); }));

async function setUp(t: TestContext, { oldServer = false } = {}) {
  // The page also plans a sync by itself. Here each test says when.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const directory = await mkdtemp(join(tmpdir(), 'goaal-sync-'));
  const goals = await openOwnGoals(directory);
  const env = createEnv(goals);
  t.after(async () => { goals.close(); await rm(directory, { recursive: true, force: true }); });
  const routes = boardRoutes();
  // Each read: what was asked, and which goals came back.
  const reads: { since: string | null; sent: string[] }[] = [];
  const hooks: { beforeSave?: () => Promise<void> } = {};
  const fetch = async (path: string, init?: RequestInit) => {
    const url = new URL(path, 'http://localhost');
    const since = url.searchParams.get('since');
    if (oldServer) url.search = '';
    const isRead = init?.method === undefined;
    if (!isRead) await hooks.beforeSave?.();
    const response = await routes.fetch(new Request(url, init), bindings(env, { paired: true, trusted: true }));
    if (isRead) {
      const body = await response.clone().json();
      reads.push({ since, sent: (body.changed ?? body.workspace?.tabs ?? []).map((sent: { id: string }) => sent.id) });
    }
    return response;
  };
  function page(cache = new Map<string, string>()) {
    const localStorage = { getItem: (key: string) => cache.get(key) ?? null, setItem: (key: string, value: string) => { cache.set(key, value); } };
    const enter = () => { for (const [name, value] of Object.entries({ fetch, localStorage })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
    enter();
    const state = { workspace: { tabs: [tab('sample')] } as Workspace };
    const sync = createWorkspaceSync({ getWorkspace: () => state.workspace, applyWorkspace: next => { state.workspace = next; }, onStatus: () => {}, isEditing: () => false });
    return {
      state, cache,
      async sync() { enter(); reads.length = 0; await sync.flush(); return structuredClone(reads); },
    };
  }
  const saved = async () => (await env.repository.read()).workspace!;
  const same = async (workspace: Workspace) => assert.equal(JSON.stringify(workspace), JSON.stringify(await saved()));
  return { env, page, hooks, saved, same };
}

test('a page loads everything once, and then only the goals that changed', async t => {
  const { env, page, same } = await setUp(t);
  await env.repository.update(workspace => { workspace.tabs.push(tab('a'), tab('b'), tab('c')); });
  const one = page();
  assert.deepEqual(await one.sync(), [{ since: null, sent: ['tab_a', 'tab_b', 'tab_c'] }]);
  assert.deepEqual(await one.sync(), [{ since: '1', sent: [] }]);
  await env.repository.update(workspace => { workspace.tabs[1]!.tree.title = 'Changed'; });
  assert.deepEqual(await one.sync(), [{ since: '1', sent: ['tab_b'] }]);
  await same(one.state.workspace);
  // Deleted, moved and new goals.
  await env.repository.update(workspace => { const [, b, c] = workspace.tabs; workspace.tabs = [c!, tab('d'), b!]; });
  assert.deepEqual(await one.sync(), [{ since: '2', sent: ['tab_d'] }]);
  assert.deepEqual(titles(one.state.workspace), ['c', 'd', 'Changed']);
  await same(one.state.workspace);
});

for (const oldServer of [false, true]) test(`after its own save, a page still gets what the server kept${oldServer ? ', also from an older server' : ''}`, async t => {
  const { env, page, hooks, same } = await setUp(t, { oldServer });
  await env.repository.update(workspace => { workspace.tabs.push(tab('a'), tab('b')); });
  const one = page();
  await one.sync();
  // Someone changes another goal between the read and the save, so the server merges the two.
  hooks.beforeSave = async () => {
    delete hooks.beforeSave;
    await env.repository.update(workspace => { workspace.tabs[1]!.tree.title = 'From an agent'; });
  };
  one.state.workspace = structuredClone(one.state.workspace);
  one.state.workspace.tabs[0]!.tree.title = 'From the page';
  await one.sync();
  assert.deepEqual(await one.sync(), [{ since: '1', sent: ['tab_a', 'tab_b'] }]);
  // The page takes the other change in with the next one.
  await env.repository.update(workspace => { workspace.tabs.push(tab('c')); });
  assert.deepEqual(await one.sync(), [{ since: '3', sent: oldServer ? ['tab_a', 'tab_b', 'tab_c'] : ['tab_c'] }]);
  assert.deepEqual(titles(one.state.workspace), ['From the page', 'From an agent', 'c']);
  await same(one.state.workspace);
});

test('after a failed request, a page loads everything again', async t => {
  const { env, page, hooks, same } = await setUp(t);
  await env.repository.update(workspace => { workspace.tabs.push(tab('a'), tab('b')); });
  const one = page();
  await one.sync();
  hooks.beforeSave = async () => { delete hooks.beforeSave; throw new TypeError('fetch failed'); };
  one.state.workspace = structuredClone(one.state.workspace);
  one.state.workspace.tabs[0]!.tree.title = 'Changed';
  t.mock.method(console, 'warn', () => {});
  assert.deepEqual(await one.sync(), [{ since: '1', sent: [] }, { since: null, sent: ['tab_a', 'tab_b'] }]);
  await same(one.state.workspace);
});

test('a save that comes too late is merged and sent again', async t => {
  const { env, page, hooks, same } = await setUp(t);
  await env.repository.update(workspace => { workspace.tabs.push(tab('a', 'A', { notes: 'First' })); });
  const one = page();
  await one.sync();
  hooks.beforeSave = async () => {
    delete hooks.beforeSave;
    await env.repository.update(workspace => { workspace.tabs[0]!.tree.notes = 'Second'; });
  };
  one.state.workspace = structuredClone(one.state.workspace);
  one.state.workspace.tabs[0]!.tree.title = 'Changed';
  await one.sync();
  await one.sync();
  assert.deepEqual([one.state.workspace.tabs[0]!.tree.title, one.state.workspace.tabs[0]!.tree.notes], ['Changed', 'Second']);
  await same(one.state.workspace);
});

test('a page that opens again loads everything, because its cache has no attachment text', async t => {
  const { env, page, same } = await setUp(t);
  const file = { id: 'attachment_1', name: 'a.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content: 'Hello', size: 5, createdAt: '2026-01-01T00:00:00.000Z' } as const;
  await env.repository.update(workspace => { workspace.tabs.push(tab('a', 'A', { attachments: [file] }), tab('b')); });
  const one = page();
  await one.sync();
  const cached = one.cache.get(SYNC_KEY)!;
  assert.ok(!cached.includes('Hello'));
  const again = page(one.cache);
  again.state.workspace = JSON.parse(cached).local;
  assert.deepEqual(await again.sync(), [{ since: null, sent: ['tab_a', 'tab_b'] }]);
  await env.repository.update(workspace => { workspace.tabs[1]!.tree.title = 'Changed'; });
  assert.deepEqual(await again.sync(), [{ since: '1', sent: ['tab_b'] }]);
  await same(again.state.workspace);
});

test('an older server, which always sends everything, still works', async t => {
  const { env, page, same } = await setUp(t, { oldServer: true });
  await env.repository.update(workspace => { workspace.tabs.push(tab('a'), tab('b')); });
  const one = page();
  await one.sync();
  await env.repository.update(workspace => { workspace.tabs[0]!.tree.title = 'Changed'; });
  assert.deepEqual(await one.sync(), [{ since: '1', sent: ['tab_a', 'tab_b'] }]);
  await same(one.state.workspace);
});

test('changes that do not fit what the page has are not used', () => {
  const known = { revision: 3, workspace: { tabs: [tab('a'), tab('b')] } };
  const delta = { revision: 4, since: 3, order: ['tab_b', 'tab_a'], changed: [tab('a', 'New')] };
  assert.deepEqual(applyDelta(known, delta), { revision: 4, workspace: { tabs: [tab('b'), tab('a', 'New')] } });
  assert.deepEqual(known.workspace.tabs, [tab('a'), tab('b')]);
  for (const wrong of [{ since: 2 }, { order: ['tab_a', 'tab_c'] }, { order: [] }, { order: undefined as never }]) assert.equal(applyDelta(known, { ...delta, ...wrong }), null);
});
