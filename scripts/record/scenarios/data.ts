import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { largeWorkspace } from '../large.ts';
import type { Json, Scenario } from '../scenario.ts';

const DATA = fileURLToPath(new URL('../../../recordings/data', import.meta.url));

// Opens a folder that a real version of Goaal saved, reads all of it, and changes it.
export const savedBy = (version: string) => async (s: Scenario): Promise<void> => {
  const c = await s.computer('Ada');
  c.useData(join(DATA, version));
  const { goals } = await c.cli('list');
  c.saveData();
  await c.cli('list');
  await c.cli('export');
  for (const goal of goals as Json[]) {
    await c.cli('tree', goal.tabId);
    await c.tool('get_goal_map', { tabId: goal.tabId });
  }
  const { threads } = await c.cli('chat', 'list');
  for (const thread of threads as Json[]) {
    await c.cli('chat', 'show', thread.taskId);
    await c.cli('task', 'work', thread.taskId);
  }
  await c.cli('chat', 'search', 'four', 'places');
  await c.cli('search', '日本語');
  await c.quiet('start', '--no-open');
  await c.http('GET', '/api/workspace');
  for (const goal of goals as Json[]) {
    const { versions } = (await c.http('GET', `/api/goal-history?goalId=${goal.tabId}`)).json;
    for (const { id } of (versions as Json[]).slice(0, 2)) await c.http('GET', `/api/goal-history?goalId=${goal.tabId}&version=${id}`);
  }
  s.note('And going on with it');
  const { added } = await c.cli('task', 'add', 'Added later', '--tab', goals[0].tabId);
  await c.cli('task', 'toggle', added.id, '--done');
  await c.cli('chat', 'join', threads[0].taskId, '--provider', 'claude', '--name', 'late');
  await c.cli('chat', 'send', threads[0].taskId, '--text', 'Carrying on');
  await c.quiet('stop');
  c.saveData();
};

export async function largeData(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const large = largeWorkspace();
  const goal = structuredClone(large.workspace.tabs[0]);
  await c.cli('import', c.file('too-many.json', JSON.stringify(largeWorkspace(41, 490))));
  await c.cli('import', c.file('large.json', JSON.stringify(large)), '--replace');
  const { goals } = await c.cli('list');
  await c.cli('tree', goals[0].tabId);
  await c.cli('search', 'blue', '日本語');
  await c.cli('search', 'is:complete', 'boxes', '--limit', '200');
  await c.tool('get_goal_map', { tabId: goals[39].tabId });
  await c.cli('task', 'add', 'One more', '--tab', goals[0].tabId);
  await c.cli('export');
  s.note('A goal of more than 5 MB');
  goal.tree.children[0].notes = 'x'.repeat(20_000);
  goal.tree.children = Array.from({ length: 270 }, (_, index) => ({ ...goal.tree.children[0], id: `node_big_${index}`, children: [] }));
  await c.cli('import', c.file('too-large.json', JSON.stringify({ version: 1, workspace: { tabs: [goal] } })));
  await c.cli('goal', 'close', goals[39].tabId);
}

// Folders that Goaal must not open, or must leave as they are.
export async function refused(s: Scenario): Promise<void> {
  const cases: Record<string, (folder: string) => void> = {
    'a newer layout': folder => writeFileSync(join(folder, 'workspace.json'), '{"format":"goaal-workspace-index","version":9,"database":"goaal.db"}'),
    'not JSON': folder => writeFileSync(join(folder, 'workspace.json'), '{broken'),
    'another file': folder => writeFileSync(join(folder, 'workspace.json'), '{"hello":"there"}'),
    'a goal is missing': folder => writeFileSync(join(folder, 'workspace.json'), '{"format":"goaal-workspace-index","version":2,"revision":5,"orderChanged":1,"deleted":{},"goals":[{"id":"tab_one","changed":3,"created":1}]}'),
    'a broken database': folder => { writeFileSync(join(folder, 'workspace.json'), '{"format":"goaal-workspace-index","version":4,"database":"control.db"}'); writeFileSync(join(folder, 'control.db'), 'not a database, and longer than one hundred bytes '.repeat(20)); },
    'no database': folder => writeFileSync(join(folder, 'workspace.json'), '{"format":"goaal-workspace-index","version":4,"database":"control.db"}'),
  };
  const c = await s.computer('Ada');
  for (const [name, prepare] of Object.entries(cases)) {
    s.note(name);
    const folder = join(c.home, name);
    mkdirSync(folder, { recursive: true });
    prepare(folder);
    for (const args of [['list'], ['chat', 'list'], ['goal', 'create', 'Must not be saved over it']]) await c.cli('--data-dir', folder, ...args);
    if (name !== 'a broken database') c.saveData(folder);
  }
  s.note('A database from a newer version');
  await c.cli('goal', 'create', 'From the future');
  c.sql('UPDATE schema_version SET version = 99');
  await c.cli('list');
  await c.cli('goal', 'create', 'Not saved');
}
