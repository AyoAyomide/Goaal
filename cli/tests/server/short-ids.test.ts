import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import { createChatRepository } from '../../server/chat-repository.ts';
import { callChatTool } from '../../server/chat-tools.ts';
import type { GoalNode, Workspace } from '../../../app/src/types.ts';
import { adoptIds, assignShortIds, cleanWireIds, findClash, movedIdNotes, resolveIdArgs, settleSavedIds } from '../../../app/src/short-ids.ts';
import { searchTasks } from '../../../app/src/search.ts';
import { mergeWorkspace } from '../../../app/src/workspace-sync.ts';
import { changeGoalCode, findBacklinks, linksToShortIds, resolveTaskLink } from '../../../app/src/task-links.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../bin/goaal.ts', import.meta.url));

test('goals get letters, tasks count from 1 in each goal, and old IDs still work', () => {
  const workspace: Workspace = { tabs: [
    { id: 'tab_a', tree: { id: 'a', title: 'A', shortId: 'id_3', children: [
      { id: 'b', title: 'B', children: [{ id: 'e', title: 'E', shortId: 'id_9' }] },
      { id: 'c', title: 'C', shortId: 'id_4' },
    ] } },
    { id: 'tab_b', tree: { id: 'd', title: 'D', shortId: 'nonsense', children: [{ id: 'f', title: 'F' }] } },
  ] };
  assert.equal(assignShortIds(workspace), true);
  const [a, d] = workspace.tabs.map(tab => tab.tree);
  assert.match(a.code!, /^[bcdfghjkmnpqrstvwxyz]{3}$/);
  assert.notEqual(a.code, d.code);
  const A = `gl_${a.code}`;
  assert.deepEqual([a, a.children![0], a.children![0].children![0], a.children![1], d.children![0]].map(node => node.shortId), [A, `${A}1`, `${A}2`, `${A}3`, `gl_${d.code}1`]);
  assert.equal(assignShortIds(workspace), false, 'IDs stay as they are');
  assert.deepEqual(resolveIdArgs(workspace, { nodeId: `${A}3`.toUpperCase(), tabId: d.shortId }), { nodeId: 'c', tabId: 'tab_b' });
  assert.equal(resolveIdArgs(workspace, { nodeId: 'ID_4' }).nodeId, 'c');
  assert.deepEqual(movedIdNotes(workspace, ['id_4', `${A}3`, 'words', 4]), [`id_4 is now ${A}3.`]);
  assert.throws(() => resolveIdArgs(workspace, { nodeId: 'id_99' }), /Task not found: id_99/);
  // A new task gets the next number, and a copy of a number gets another.
  a.children!.push({ id: 'g', title: 'G' }, { id: 'h', title: 'H', number: 2 });
  assignShortIds(workspace);
  assert.deepEqual(a.children!.slice(2).map(node => node.shortId), [`${A}4`, `${A}5`]);
  // A deleted task's number is not used again, so an old message never names another task.
  a.children!.pop();
  a.children!.push({ id: 'i', title: 'I' });
  assignShortIds(workspace);
  assert.equal(a.children!.at(-1)!.shortId, `${A}6`);
  assert.throws(() => resolveIdArgs(workspace, { nodeId: `${A}5` }), /Task not found/);
});

test('the CLI shows and accepts short IDs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-short-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);

  const goal = await cli('goal', 'create', 'Short goal', '--template', 'blank');
  const [listed] = (await cli('list')).goals;
  assert.match(listed.shortId, /^gl_[a-z]{3}$/);
  const parent = await cli('task', 'add', 'Parent', '--tab', listed.shortId);
  const parentId = parent.added.shortId;
  assert.equal(parentId, `${listed.shortId}1`);
  const child = await cli('task', 'add', 'Child', '--parent', parentId);
  const childId = child.added.shortId;
  assert.equal(childId, `${listed.shortId}2`);
  const done = await cli('task', 'toggle', childId, '--done');
  assert.equal(done.completed, true);
  const tree = await exec(process.execPath, [cliPath, 'tree', goal.tabId], { env });
  assert.match(tree.stdout, new RegExp(`\\[x\\] Child \\(100%\\) \\[${childId}\\]`));
  const removed = await cli('task', 'delete', parentId);
  assert.equal(removed.deletedShortId, parentId);
  await assert.rejects(cli('task', 'toggle', childId), /Task not found/);
});

test('existing shares upgrade offline, keeping local links, chats, CLI commands and pre-share history', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const original = createWorkspaceRepository(directory);
  await original.update(ws => ws.tabs.push(
    { id: 'tab_team', tree: { id: 'node_team', title: 'Team', notes: '[Plan](#id_2)', children: [{ id: 'node_plan', title: 'Plan' }] } },
    { id: 'tab_home', tree: { id: 'node_home', title: 'Home' } },
  ));
  await original.update(ws => { ws.tabs[0].tree.children![0].title = 'Rename'; });
  const version = (await original.goalHistory('tab_team'))!.versions![0].id;
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId: 'tab_team' }] }));
  const repo = createWorkspaceRepository(directory);
  const { workspace, revision } = await repo.read();
  const child = workspace!.tabs[0].tree.children![0];
  const id = child.shortId!;
  const team = workspace!.tabs[0].tree;
  assert.equal(id, `gl_${team.code}1`);
  assert.equal(team.sharedIds, true);
  assert.equal((await repo.read()).revision, revision);
  assert.equal((await repo.goalHistory('tab_team'))!.versions!.length, 1);
  const restored = (await repo.restoreGoal('tab_team', version, revision))!.workspace.tabs[0].tree;
  assert.equal(restored.children![0].shortId, id);
  assert.equal(resolveTaskLink({ tabs: [{ id: 'tab_team', tree: restored }] }, 'id_2') ?? null, null);
  const chats = createChatRepository(directory);
  await callChatTool(chats, 'goaal_chat_create_thread', { taskId: id, userId: 'sam', request: 'Test', acceptanceCriteria: ['Done'] });
  for (const ref of [id, id.toUpperCase(), child.id]) assert.equal((await chats.find(ref)).taskId, child.id);

  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);
  assert.equal((await cli('search', id.toLowerCase())).results[0].nodeId, child.id);
  assert.equal((await cli('task', 'toggle', id, '--done')).completed, true);
  const added = (await cli('task', 'add', 'New', '--parent', id)).added;
  assert.equal(added.shortId, `gl_${team.code}2`);
  assert.equal((await cli('task', 'delete', added.shortId)).deletedNodeId, added.id);
});

test('goals shared by Goaal 1.4.0 get numbers once, and their codes still work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-codes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await createWorkspaceRepository(directory).update(ws => ws.tabs.push(
    { id: 'tab_team', tree: { id: 'node_team', title: 'Team', children: [{ id: 'node_plan', title: 'Plan' }, { id: 'node_new', title: 'New' }] } },
    { id: 'tab_home', tree: { id: 'node_home', title: 'Home' } },
  ));
  // As 1.4.0 saved it: codes, the old number for a task from before sharing, none for a later one.
  const file = join(directory, 'goals', 'tab_team', 'goal.json');
  const code = 'G9HB-8R7HZ0BKL9';
  await writeFile(file, JSON.stringify({ format: 'goaal-goal', id: 'tab_team', tree: { id: 'node_team', title: 'Team', sharedIds: true, shortId: 'G9HB-0000000000', localId: 'id_7', children: [
    { id: 'node_plan', title: 'Plan', shortId: code, localId: 'id_9' }, { id: 'node_new', title: 'New', shortId: 'G9HB-1111111111', notes: `[Plan](#${code})` },
  ] } }));
  const repo = createWorkspaceRepository(directory);
  const { workspace, revision } = await repo.read();
  const team = workspace!.tabs[0].tree;
  assert.deepEqual(team.children!.map(node => node.shortId), [`gl_${team.code}1`, `gl_${team.code}2`]);
  assert.match(await readFile(file, 'utf8'), /"number": 2/, 'saved, so that later changes cannot alter it');
  assert.equal(resolveIdArgs(workspace!, { nodeId: 'id_9' }).nodeId, 'node_plan');
  assert.equal((await repo.read()).revision, revision);
  assert.equal(resolveIdArgs(workspace!, { nodeId: code.toLowerCase() }).nodeId, 'node_plan');
  assert.equal(findBacklinks(workspace, 'node_plan')[0].nodeId, 'node_new');
});

test('a stale page or undo does not free the number of a deleted task', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-last-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = createWorkspaceRepository(directory);
  await repo.update(ws => ws.tabs.push({ id: 'tab_a', tree: { id: 'node_a', title: 'A' } }));
  const { workspace: stale } = await repo.read();
  await repo.update(ws => { ws.tabs[0].tree.children = [{ id: 'node_b', title: 'B' }]; });
  await repo.update(ws => { ws.tabs[0].tree = stale!.tabs[0].tree; });
  await repo.update(ws => { ws.tabs[0].tree.children = [{ id: 'node_c', title: 'C' }]; });
  assert.equal((await repo.read()).workspace!.tabs[0].tree.children![0].number, 2);
});

test('an old ID works in the CLI, which says what it is now', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-moved-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await createWorkspaceRepository(directory).update(ws => ws.tabs.push({ id: 'tab_a', tree: { id: 'node_a', title: 'A' } }));
  // As saved before gl_ IDs.
  await writeFile(join(directory, 'goals', 'tab_a', 'goal.json'), JSON.stringify({ format: 'goaal-goal', id: 'tab_a', tree: { id: 'node_a', title: 'A', shortId: 'id_7', children: [{ id: 'node_b', title: 'B', shortId: 'id_8' }] } }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const { stdout, stderr } = await exec(process.execPath, [cliPath, 'task', 'toggle', 'id_8', '--done'], { env });
  const { shortId, completed } = JSON.parse(stdout);
  assert.equal(completed, true);
  assert.match(shortId, /^gl_[a-z]{3}1$/);
  assert.equal(stderr.trim(), `id_8 is now ${shortId}.`);
});

// "Home" is private. "Team" was shared by someone whose Goaal picked the same letters.
const clashing = (): Workspace => {
  const ws: Workspace = { tabs: [
    { id: 'tab_home', tree: { id: 'node_home', title: 'Home', code: 'kfm', notes: '[Mine](#gl_kfm1) [full](#node_mine)', children: [{ id: 'node_mine', title: 'Mine', number: 1 }] } },
    { id: 'tab_team', tree: { id: 'node_team', title: 'Team', code: 'kfm', sharedIds: true, notes: '[Ours](#gl_kfm1)', children: [{ id: 'node_ours', title: 'Ours', number: 1 }, { id: 'node_late', title: 'Late', number: 2 }] } },
    { id: 'tab_misc', tree: { id: 'node_misc', title: 'Misc', code: 'rtp', notes: '[Home](#gl_kfm) [task](#gl_kfm1)' } },
  ] };
  assignShortIds(ws);
  return ws;
};

test('an ID that two goals use is never guessed', () => {
  const ws = clashing();
  assert.throws(() => resolveIdArgs(ws, { nodeId: 'gl_kfm1' }), /gl_kfm1 fits more than one task: "Mine" in "Home" \(node_mine\); "Ours" in "Team" \(node_ours\)/);
  assert.throws(() => resolveIdArgs(ws, { tabId: 'gl_kfm' }), /"Home" in "Home" \(tab_home\); "Team" in "Team" \(tab_team\)/);
  assert.equal(resolveIdArgs(ws, { tabId: 'tab_team', nodeId: 'gl_kfm1' }).nodeId, 'node_ours');
  assert.equal(resolveIdArgs(ws, { nodeId: 'gl_kfm2' }).nodeId, 'node_late', 'only one goal has a task 2');
  // A link means the task in its own goal.
  assert.deepEqual(findBacklinks(ws, 'node_ours').map(task => task.nodeId), ['node_team']);
  const linking = linksToShortIds({ ...ws.tabs[1].tree, notes: '[a](#node_mine) [b](#node_ours)' }, ws);
  assert.equal(linking.notes, '[a](#node_mine) [b](#gl_kfm1)');
});

test('changing the letters of a goal keeps its links and its old IDs', () => {
  const ws = clashing();
  const clash = findClash(ws)!;
  assert.deepEqual([clash.mine.id, clash.other.id], ['tab_home', 'tab_team'], 'only the private goal can change');
  changeGoalCode(ws, 'tab_home');
  const [home, team, misc] = ws.tabs.map(tab => tab.tree);
  const now = home.shortId!;
  assert.notEqual(now, 'gl_kfm');
  assert.equal(home.children![0].shortId, `${now}1`);
  assert.equal(findClash(ws), null);
  assert.equal(assignShortIds(ws), false);
  assert.equal(home.notes, `[Mine](#${now}1) [full](#node_mine)`);
  assert.equal(team.notes, '[Ours](#gl_kfm1)');
  assert.equal(misc.notes, `[Home](#${now}) [task](#${now}1)`);
  // gl_kfm1 in an old email can mean either task, so both are named, with the ID each has now.
  assert.throws(() => resolveIdArgs(ws, { nodeId: 'gl_kfm1' }), new RegExp(`"Mine" in "Home", which is now ${now}1 \\(node_mine\\); "Ours" in "Team" \\(node_ours\\)`));
  // Search lists the task that has the ID now first.
  assert.deepEqual(searchTasks(ws, 'GL_KFM1').filter(hit => hit.match === 'id').map(hit => hit.nodeId), ['node_ours', 'node_mine']);
  // A task added after the change never had the old letters.
  home.children!.push({ id: 'node_new', title: 'New' });
  assignShortIds(ws);
  assert.equal(resolveIdArgs(ws, { nodeId: 'gl_kfm2' }).nodeId, 'node_late');
  // Without the other goal there is nothing to ask.
  ws.tabs.splice(1, 1);
  assert.equal(resolveIdArgs(ws, { nodeId: 'gl_kfm1' }).nodeId, 'node_mine');
  assert.deepEqual(movedIdNotes(ws, ['gl_kfm']), [`gl_kfm is now ${now}.`]);
});

test('after a merge the agreed IDs stay, and a local clash gives way', () => {
  const tree = (code: string, ...children: GoalNode[]): GoalNode => ({ id: 'root', title: 'Team', code, sharedIds: true, children });
  const mine = { id: 'mine', title: 'Mine', number: 2 };
  const theirs = { id: 'theirs', title: 'Theirs', number: 2 };
  const both = { id: 'both', title: 'Both', number: 8 };
  const merged = tree('kfm', structuredClone(mine), structuredClone(theirs), structuredClone(both));
  adoptIds(merged, tree('kfm', mine, both));
  adoptIds(merged, tree('rtp', theirs, { ...both, number: 3 }));
  assignShortIds({ tabs: [{ id: 'tab', tree: merged }] });
  assert.deepEqual(merged.children!.map(node => node.shortId), ['gl_rtp4', 'gl_rtp2', 'gl_rtp3']);
  // A goal from an older Goaal, without IDs, changes nothing.
  adoptIds(merged, { id: 'root', title: 'Team' });
  assert.equal(merged.code, 'rtp');
});

test('IDs from other members are checked, and private old numbers are not sent', () => {
  const tree = { id: 'root', title: 'Team', code: 'x"y', formerIds: [{ id: 'id_4' }, { id: 'gl_kfm' }, { id: '<b>' }], children: [
    { id: 'a', title: 'A', number: -1, code: 'kfm', formerIds: 'junk' },
  ] } as unknown as GoalNode;
  assert.deepEqual(cleanWireIds(tree), { id: 'root', title: 'Team', formerIds: [{ id: 'gl_kfm' }], children: [{ id: 'a', title: 'A' }] });
});

test('a task an agent saved keeps its ID when the app added one at the same time', () => {
  const goal = (under: GoalNode[], after: GoalNode[]): Workspace => {
    const ws: Workspace = { tabs: [{ id: 'tab', tree: { id: 'root', title: 'Goal', code: 'kfm', children: [{ id: 'a', title: 'A', number: 1, children: under }, ...after] } }] };
    assignShortIds(ws);
    return ws;
  };
  const [base, page, saved] = [goal([], []), goal([{ id: 'mine', title: 'Mine' }], []), goal([], [{ id: 'agent', title: 'Agent' }])];
  const merged = structuredClone(mergeWorkspace(base, page, saved));
  settleSavedIds(merged, saved, page);
  const [a, agent] = merged.tabs[0].tree.children!;
  assert.equal(agent.shortId, 'gl_kfm2', 'the agent was told this ID');
  assert.equal(a.children![0].shortId, 'gl_kfm3');
  assert.throws(() => resolveIdArgs(merged, { nodeId: 'gl_kfm2' }), /fits more than one task/, 'it was also shown in the app, so ask');
});
