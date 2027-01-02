import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, relay, syncAll } from './program.ts';
import { createApp } from '../src/app.ts';
import { readSettings } from '../src/config.ts';
import { validWorkspace } from '../src/models/goal-rules.ts';
import { mergeWorkspace } from '../src/shared/merge.ts';
import { playbookHasUpdate } from '../src/shared/playbooks.ts';
import { parsePopularPlaybooks, POPULAR_PLAYBOOKS } from '../src/shared/popular-playbooks.ts';

const MAX = { providerHandle: 'claude-code', agentName: 'Max' };

test('playbooks live in a hidden library with separate limits and can be saved from task subtasks', async t => {
  const one = goaal(t, { name: 'playbooks-library', env: { GOAAL_MAX_PLAYBOOKS: '2' } });
  const goal = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: '3D Modeling' });
  const { added: model } = await one.tool<{ added: { id: string; shortId: string } }>('add_task', { title: 'Export hero mesh', parentId: goal.rootId });
  await one.tool('add_task', { title: 'Check UV seams', parentId: model.id });
  await one.tool('add_task', { title: 'Bake normal map', parentId: model.id });

  // Create a playbook directly and another from an existing task's subtasks.
  const pb1 = await one.tool<{ playbookId: string; stepCount: number }>('save_playbook', {
    title: 'Export format',
    steps: [{ title: 'Check the scale' }, { title: 'Check the proportions', notes: 'Compare against 1.8m human ref' }],
    rules: ['Use meters for all exports'],
    by: 'person:Sam',
  });
  assert.equal(pb1.stepCount, 2);

  const pb2 = await one.tool<{ playbookId: string; stepCount: number }>('save_playbook', {
    fromTaskId: model.shortId,
    title: 'Mesh Prep',
  });
  assert.equal(pb2.stepCount, 2);

  // Hidden from goal lists and search, visible in list_playbooks.
  const { goals } = await one.tool<{ goals: { tabId: string; title: string }[] }>('list_goals');
  assert.deepEqual(goals.map(g => g.title), ['3D Modeling']);
  const search = await one.tool<{ results: { title: string }[] }>('search_tasks', { query: 'proportions' });
  assert.equal(search.results.length, 0);

  const { playbooks } = await one.tool<{ playbooks: { playbookId: string; title: string; rulesCount: number; steps: { title: string }[] }[] }>('list_playbooks');
  assert.deepEqual(playbooks.map(p => p.title), ['Export format', 'Mesh Prep']);
  assert.equal(playbooks[0]!.rulesCount, 1);

  // Respects GOAAL_MAX_PLAYBOOKS separately from goals.
  await assert.rejects(
    one.tool('save_playbook', { title: 'Third playbook', steps: [{ title: 'Step' }] }),
    /You can have 2 playbooks here/,
  );

  // Deleting a playbook frees room without affecting goals.
  await one.tool('delete_playbook', { playbookId: pb2.playbookId });
  assert.equal((await one.tool<{ playbooks: unknown[] }>('list_playbooks')).playbooks.length, 1);
});

test('attached playbooks block finish_task even with Review on, inherit rules onto the whole task, and allow ticking steps without answering rules per tick', async t => {
  const one = goaal(t, { name: 'playbooks-strict' });
  const goal = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: 'Release App' });
  await one.tool('set_review_step', { tabId: goal.tabId, on: true });
  const { added: task } = await one.tool<{ added: { id: string; shortId: string } }>('add_task', {
    title: 'Ship v2.4', parentId: goal.rootId, rules: ['Run full test suite'], by: 'person:Sam',
  });

  const pb = await one.tool<{ playbookId: string }>('save_playbook', {
    title: 'Export format',
    steps: [{ title: 'Check the scale' }, { title: 'Check the proportions' }],
    rules: ['Verify dimensions in meters'],
    by: 'person:Sam',
  });

  const attached = await one.tool<{ playbookId: string; steps: { taskId: string; title: string }[] }>('attach_playbook', {
    playbookId: pb.playbookId, taskId: task.shortId,
  });
  assert.equal(attached.steps.length, 2);

  // claim_task returns playbook steps AND inherits rules from both the task and the attached playbook.
  const claimed = await one.tool<{
    agentId: string;
    claim: { id: string };
    rules: { ruleId: string; text: string; from?: string }[];
    playbooks: { playbookId: string; title: string; done: number; total: number; steps: { taskId: string; shortId: string; title: string; completed: boolean }[] }[];
  }>('claim_task', { taskId: task.shortId, ...MAX });

  assert.equal(claimed.playbooks.length, 1);
  assert.deepEqual(claimed.playbooks[0]!.steps.map(s => s.title), ['Check the scale', 'Check the proportions']);
  const ruleTexts = claimed.rules.map(r => r.text);
  assert.ok(ruleTexts.includes('Run full test suite'));
  assert.ok(ruleTexts.includes('Verify dimensions in meters'), 'playbook rules must cover the whole parent task');

  const allRuleAnswers = claimed.rules.map(r => ({ ruleId: r.ruleId, followed: true, note: `Verified: ${r.text}` }));

  // Even with Review ON, open playbook steps block finish_task.
  await assert.rejects(
    one.tool('finish_task', { taskId: task.shortId, agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'Tried early', rules: allRuleAnswers }),
    /open playbook steps/,
  );

  // Agents can tick each playbook step with toggle_task without answering the parent task's rules each time.
  const step1 = claimed.playbooks[0]!.steps[0]!;
  const step2 = claimed.playbooks[0]!.steps[1]!;
  await one.tool('toggle_task', { nodeId: step1.shortId, completed: true, by: 'agent:claude-code:Max' });

  // Progress counts the attached playbook as one part (50% with 1 of 2 steps done).
  const mid = await one.tool<{ playbooks: { done: number; total: number }[] }>('get_task_work', { taskId: task.shortId });
  assert.deepEqual([mid.playbooks[0]!.done, mid.playbooks[0]!.total], [1, 2]);

  // Still blocked until the second step is ticked.
  await assert.rejects(
    one.tool('finish_task', { taskId: task.shortId, agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'One step left', rules: allRuleAnswers }),
    /open playbook steps/,
  );

  await one.tool('toggle_task', { nodeId: step2.shortId, completed: true });

  // Missing the playbook's rule answer still blocks finish_task.
  const onlyTaskRule = claimed.rules.filter(r => r.text === 'Run full test suite').map(r => ({ ruleId: r.ruleId, followed: true, note: 'Passed' }));
  await assert.rejects(
    one.tool('finish_task', { taskId: task.shortId, agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'Forgot playbook rule', rules: onlyTaskRule }),
    /Verify dimensions in meters/,
  );

  // With all playbook steps ticked and all rules (task + playbook) answered, finish_task succeeds (enters Review).
  const finished = await one.tool<{ task: { state: string } }>('finish_task', {
    taskId: task.shortId, agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'All steps and rules verified', rules: allRuleAnswers,
  });
  assert.equal(finished.task.state, 'review');
});

test('editing a playbook offers an update and preserves ticks on unchanged steps, and CLI playbook commands work end-to-end', async t => {
  const one = goaal(t, { name: 'playbooks-update-cli' });
  const goal = await one.cli<{ tabId: string; rootId: string }>('goal', 'create', 'CLI Playbooks');
  const { added: task } = await one.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Model chair', '--parent', goal.rootId);

  const created = await one.cli<{ playbookId: string; version: string }>('playbook', 'save', 'Export format', '--step', 'Check the scale', '--step', 'Check the proportions');
  const listed = await one.cli<{ playbooks: { playbookId: string; title: string }[] }>('playbook', 'list');
  assert.deepEqual(listed.playbooks.map(p => p.title), ['Export format']);

  const attached = await one.cli<{ playbookId: string; steps: { taskId: string; title: string }[] }>('playbook', 'attach', created.playbookId, task.shortId);
  await one.cli('task', 'toggle', attached.steps[0]!.taskId, '--done');

  // Edit the library playbook: keep step 1 unchanged, add step 3.
  await one.cli('playbook', 'save', 'Export format', '--id', created.playbookId, '--step', 'Check the scale', '--step', 'Check the proportions', '--step', 'Export GLB');

  // Editing library never mutates the attached copy automatically.
  const beforeUpdate = await one.read();
  const taskNode = beforeUpdate.workspace.tabs.find(tab => tab.id === goal.tabId)!.tree.children![0]!;
  const copyBefore = taskNode.children![0]!;
  assert.equal(copyBefore.children!.length, 2);
  assert.equal(playbookHasUpdate(copyBefore, beforeUpdate.workspace.tabs), true);

  // Updating keeps the tick on the unchanged step ("Check the scale") and adds the new step unticked.
  const updated = await one.cli<{ updated: boolean; steps: { title: string; completed: boolean }[] }>('playbook', 'attach', created.playbookId, task.shortId, '--update');
  assert.equal(updated.updated, true);
  assert.deepEqual(updated.steps.map(s => [s.title, s.completed]), [
    ['Check the scale', true],
    ['Check the proportions', false],
    ['Export GLB', false],
  ]);

  // Remove and delete via CLI.
  await one.cli('playbook', 'remove', created.playbookId, task.shortId);
  const workAfter = await one.cli<{ playbooks?: unknown[] }>('task', 'work', task.shortId);
  assert.equal(workAfter.playbooks, undefined);
  await one.cli('playbook', 'delete', created.playbookId);
  assert.equal((await one.cli<{ playbooks: unknown[] }>('playbook', 'list')).playbooks.length, 0);
});

test('playbooks merge independent step ticks when shared, hold imported/shared rules for user agreement, and stay readable by older Goaal versions', async t => {
  const { url } = await relay(t);
  const ada = goaal(t, { name: 'pb-ada' });
  const ben = goaal(t, { name: 'pb-ben' });

  const goal = await ada.tool<{ tabId: string; rootId: string }>('create_goal', { title: 'Shared Asset' });
  const { added: task } = await ada.tool<{ added: { id: string; shortId: string } }>('add_task', { title: 'Ship mesh', parentId: goal.rootId });
  const pb = await ada.tool<{ playbookId: string }>('save_playbook', {
    title: 'QA Checklist',
    steps: [{ title: 'Check scale' }, { title: 'Check textures' }],
    rules: ['Keep triangles under 50k'],
    by: 'person:Ada',
  });
  const attached = await ada.tool<{ steps: { taskId: string }[] }>('attach_playbook', { playbookId: pb.playbookId, taskId: task.shortId });

  const share = await ada.shares.share(goal.tabId, url);
  await ben.shares.join(share.code, { name: 'Ben' });
  await syncAll(ada, ben);

  // On Ben's computer, rules from Ada's attached playbook wait for Ben's agreement (rulesToAgree).
  const benWork = await ben.tool<{ rules?: unknown[]; rulesToAgree?: { ruleId: string; text: string }[]; playbooks: { steps: { taskId: string; shortId: string }[] }[] }>('get_task_work', { taskId: task.id });
  assert.equal(benWork.rules, undefined);
  assert.equal(benWork.rulesToAgree?.length, 1);
  assert.equal(benWork.rulesToAgree![0]!.text, 'Keep triangles under 50k');

  // Ada ticks step 1 while Ben ticks step 2 concurrently -> both ticks survive merge.
  await ada.tool('toggle_task', { nodeId: attached.steps[0]!.taskId, completed: true });
  await ben.tool('toggle_task', { nodeId: benWork.playbooks[0]!.steps[1]!.taskId, completed: true });
  await syncAll(ada, ben);
  await syncAll(ada, ben);

  const adaAfter = await ada.tool<{ playbooks: { done: number; total: number; steps: { completed: boolean }[] }[] }>('get_task_work', { taskId: task.id });
  const benAfter = await ben.tool<{ playbooks: { done: number; total: number; steps: { completed: boolean }[] }[] }>('get_task_work', { taskId: task.id });
  assert.deepEqual(adaAfter.playbooks[0]!.steps.map(s => s.completed), [true, true]);
  assert.deepEqual(benAfter.playbooks[0]!.steps.map(s => s.completed), [true, true]);

  // Export/import keeps playbook marks and holds imported playbook rules as unconfirmed until agreed.
  const backup = await ada.tool<{ workspace: unknown }>('export_workspace');
  const fresh = goaal(t, { name: 'pb-import' });
  await fresh.tool('import_workspace', { data: backup as Record<string, unknown>, mode: 'replace' });
  const importedPlaybooks = await fresh.tool<{ playbooks: { title: string }[] }>('list_playbooks');
  assert.deepEqual(importedPlaybooks.playbooks.map(p => p.title), ['QA Checklist']);
  const importedGoals = await fresh.tool<{ goals: { tabId: string; title: string }[] }>('list_goals');
  const importedMap = await fresh.tool<{ tree: { children: { id: string }[] } }>('get_goal_map', { tabId: importedGoals.goals[0]!.tabId, detail: 'full' });
  const importedWork = await fresh.tool<{ rules?: unknown[]; rulesToAgree?: { text: string }[] }>('get_task_work', { taskId: importedMap.tree.children[0]!.id });
  assert.equal(importedWork.rules, undefined);
  assert.equal(importedWork.rulesToAgree?.[0]?.text, 'Keep triangles under 50k');

  // Older Goaal compatibility: stripping playbook/playbookCopy/playbookStep leaves a valid workspace
  // where playbooks are normal goals and attached steps are normal subtasks (and mergeWorkspace still works).
  const stripped = JSON.parse(JSON.stringify((await ada.read()).workspace), (key, value) =>
    key === 'playbook' || key === 'playbookCopy' || key === 'playbookStep' ? undefined : value);
  assert.equal(validWorkspace(stripped), true);
  assert.equal(stripped.tabs.length, 2);
  assert.equal(mergeWorkspace(stripped, stripped, stripped).tabs.length, 2);
});

test('popular playbooks route is off by default for self-hosting/local and enabled only via GOAAL_POPULAR_PLAYBOOKS=1', async t => {
  const baseEnv = {
    GOAAL_AUTH: 'openid',
    GOAAL_AUTH_ISSUER: 'https://goaal.app',
    GOAAL_AUTH_AUDIENCE: 'goaal',
    GOAAL_AUTH_KEYS: '{"keys":[]}',
    GOAAL_ALLOWED_ORIGINS: 'https://goaal.app',
  };

  // Self-hosting default (GOAAL_POPULAR_PLAYBOOKS unset): returns 404.
  const selfHostedApp = createApp(readSettings(baseEnv), { users: {} as never });
  const offRes = await selfHostedApp.fetch(new Request('https://api.example.com/api/playbooks/popular'));
  assert.equal(offRes.status, 404);

  // Hosted Goaal (GOAAL_POPULAR_PLAYBOOKS=1): serves popular playbooks publicly with CORS and edge caching.
  const hostedApp = createApp(readSettings({ ...baseEnv, GOAAL_POPULAR_PLAYBOOKS: '1' }), { users: {} as never });
  const hostedRes = await hostedApp.fetch(new Request('https://api.goaal.app/api/playbooks/popular', {
    headers: { Origin: 'https://goaal.app' },
  }));
  assert.equal(hostedRes.status, 200);
  assert.equal(hostedRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(hostedRes.headers.get('cache-control'), 'public, max-age=3600');
  const hostedBody = await hostedRes.json() as { playbooks: unknown[]; source: string };
  assert.equal(hostedBody.source, 'hosted');
  assert.equal(parsePopularPlaybooks(hostedBody.playbooks)?.length, POPULAR_PLAYBOOKS.length);

  // Validator rejects malformed catalogs.
  assert.equal(parsePopularPlaybooks([]), null);
  assert.equal(parsePopularPlaybooks([{ id: 'BAD SLUG!', title: 'X', category: 'Y', summary: 'Z', steps: [{ title: 'S' }] }]), null);

  // Local computer server does not expose /api/playbooks/popular.
  const local = goaal(t, { name: 'popular-off-local' });
  const localRes = await fetch(`${await local.url()}/api/playbooks/popular`);
  assert.equal(localRes.status, 404);
});

interface Kept { id: string; title: string; notes?: string; shortId: string; completed: boolean; attachments?: unknown[]; children: Kept[]; playbookCopy?: { sourceId: string }; playbookStep?: string; playbook?: boolean }
const treesOf = async (one: ReturnType<typeof goaal>) => (await one.tool<{ workspace: { tabs: { id: string; tree: Kept }[] } }>('export_workspace')).workspace.tabs;

test('changing the steps of a playbook keeps what is on them, and an update keeps IDs and tasks that someone added', async t => {
  const one = goaal(t, { name: 'playbooks-keep' });
  const goal = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: 'Plan' });
  const add = async (title: string, parentId: string) => (await one.tool<{ added: { id: string } }>('add_task', { title, parentId })).added.id;
  const source = await add('Release', goal.rootId);
  const step = await add('Test', source);
  await add('Unit tests', step);
  await one.tool('set_notes', { nodeId: step, notes: 'How to test' });
  await one.tool('add_attachment', { targetId: step, name: 'a.txt', content: 'Hello' });
  const { playbookId } = await one.tool<{ playbookId: string }>('save_playbook', { fromTaskId: source });
  const host = await add('Version 2', goal.rootId);
  await one.tool('attach_playbook', { playbookId, taskId: host });
  const copyOf = async () => (await treesOf(one)).flatMap(tab => tab.tree.children).find(task => task.id === host)!.children.find(child => child.playbookCopy)!;
  const before = await copyOf();

  await one.tool('save_playbook', { playbookId, steps: [{ title: 'Test' }, { title: 'Ship' }] });
  const library = (await treesOf(one)).find(tab => tab.id === playbookId)!.tree.children;
  assert.deepEqual(library.map(item => [item.title, item.notes, item.attachments?.length ?? 0, item.children.map(child => child.title)]), [['Test', 'How to test', 1, ['Unit tests']], ['Ship', undefined, 0, []]]);

  await one.tool('attach_playbook', { playbookId, taskId: host, update: true });
  const after = await copyOf();
  assert.deepEqual([after.shortId, after.children[0]!.shortId], [before.shortId, before.children[0]!.shortId]);
  assert.deepEqual(after.children.map(child => child.title), ['Test', 'Ship']);

  // Nothing goes between the steps, by the tools or otherwise.
  await assert.rejects(one.tool('move_task', { nodeId: source, parentId: after.id }), /attached playbook/);

  // A file has all links between goals and playbooks, and so do its copies.
  await one.tool('import_workspace', { data: { workspace: { tabs: await treesOf(one) } }, mode: 'replace' });
  const restored = await treesOf(one);
  const shelf = restored.find(tab => tab.tree.playbook)!;
  const attached = restored.flatMap(tab => tab.tree.children).flatMap(task => task.children).find(child => child.playbookCopy)!;
  assert.equal(attached.playbookCopy!.sourceId, shelf.id);
  assert.deepEqual(attached.children.map(child => child.playbookStep), shelf.tree.children.map(child => child.id));
});

test('an update keeps the work on steps that did not change: ticks, files that someone added and who it is for', async t => {
  const one = goaal(t, { name: 'playbooks-work' });
  const goal = await one.tool<{ rootId: string }>('create_goal', { title: 'Plan' });
  const add = async (title: string, parentId: string) => (await one.tool<{ added: { id: string } }>('add_task', { title, parentId })).added.id;
  const source = await add('Release', goal.rootId);
  const step = await add('Test', source);
  await one.tool('set_notes', { nodeId: step, notes: '- [ ] Run the tests\n- [ ] Read the log' });
  for (const name of ['kept.txt', 'old.txt']) await one.tool('add_attachment', { targetId: step, name, content: name });
  await one.tool('add_attachment', { targetId: source, name: 'checklist.txt', content: 'All' });
  const { playbookId } = await one.tool<{ playbookId: string }>('save_playbook', { fromTaskId: source });
  const names = (files?: unknown[]) => (files as { name: string }[] | undefined ?? []).map(file => file.name).sort();
  const library = async () => (await treesOf(one)).find(tab => tab.id === playbookId)!.tree;
  assert.deepEqual(names((await library()).attachments), ['checklist.txt'], 'the files of the task itself are in the playbook too');

  const host = await add('Version 2', goal.rootId);
  await one.tool('attach_playbook', { playbookId, taskId: host });
  const copyOf = async () => (await treesOf(one)).flatMap(tab => tab.tree.children).find(task => task.id === host)!.children.find(child => child.playbookCopy)! as Kept & { children: (Kept & { assignee?: string })[] };
  const before = (await copyOf()).children[0]!;
  await one.tool('toggle_task', { nodeId: before.id, completed: true });
  await one.tool('add_attachment', { targetId: before.id, name: 'result.txt', content: 'Passed' });
  await one.tool('add_attachment', { targetId: (await copyOf()).id, name: 'summary.txt', content: 'Good' });
  await one.tool('assign_task', { nodeId: before.id, assignee: 'person:Sam' });

  // The playbook gets a step, and loses a file.
  const [librarySteps] = [(await library()).children];
  const old = (librarySteps[0]!.attachments as { id: string; name: string }[]).find(file => file.name === 'old.txt')!;
  await one.tool('remove_attachment', { targetId: librarySteps[0]!.id, attachmentId: old.id });
  await one.tool('save_playbook', { playbookId, steps: [{ title: 'Test' }, { title: 'Ship' }] });
  for (let time = 0; time < 2; time++) {
    await one.tool('attach_playbook', { playbookId, taskId: host, update: true });
    const copy = await copyOf();
    const after = copy.children[0]!;
    assert.deepEqual([after.id, after.shortId, after.completed, after.notes, after.assignee], [before.id, before.shortId, true, '- [x] Run the tests\n- [x] Read the log', 'person:Sam']);
    assert.deepEqual(names(after.attachments), ['kept.txt', 'result.txt']);
    assert.deepEqual(names(copy.attachments), ['checklist.txt', 'summary.txt']);
    assert.deepEqual(copy.children.map(child => child.title), ['Test', 'Ship']);
  }

  // Other text in the notes is a change, so the step starts again. Files that someone added stay.
  await one.tool('set_notes', { nodeId: librarySteps[0]!.id, notes: '- [ ] Run all tests' });
  await one.tool('attach_playbook', { playbookId, taskId: host, update: true });
  const changed = (await copyOf()).children[0]!;
  assert.deepEqual([changed.completed, changed.notes, names(changed.attachments)], [false, '- [ ] Run all tests', ['kept.txt', 'result.txt']]);
});

test('a playbook step counts as done by its checkboxes, and open again when one is cleared', async t => {
  const one = goaal(t, { name: 'playbooks-checks' });
  for (const review of [false, true]) {
    const goal = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: review ? 'With review' : 'Without' });
    if (review) await one.tool('set_review_step', { tabId: goal.tabId, on: true });
    const { added: task } = await one.tool<{ added: { id: string } }>('add_task', { title: 'Ship', parentId: goal.rootId });
    const { playbookId } = await one.tool<{ playbookId: string }>('save_playbook', { title: `Checks ${review}`, steps: [{ title: 'Look', notes: '- [ ] one\n- [ ] two' }] });
    const { steps } = await one.tool<{ steps: { taskId: string }[] }>('attach_playbook', { playbookId, taskId: task.id });
    const claimed = await one.tool<{ agentId: string; claim: { id: string } }>('claim_task', { taskId: task.id, ...MAX });
    const check = (item: number, done: boolean) => one.tool('check_note', { nodeId: steps[0]!.taskId, item, done });
    const finish = () => one.tool<{ task: { state: string } }>('finish_task', { taskId: task.id, agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'Done' });
    const progress = async () => (await one.tool<{ playbooks: { done: number; steps: { completed: boolean }[] }[] }>('get_task_work', { taskId: task.id })).playbooks[0]!;

    await check(1, true);
    await assert.rejects(finish(), /open playbook steps/);
    await check(2, true);
    assert.deepEqual([(await progress()).done, (await progress()).steps[0]!.completed], [1, true]);
    await check(1, false);
    assert.equal((await progress()).done, 0);
    await assert.rejects(finish(), /open playbook steps/);
    await check(1, true);
    assert.equal((await finish()).task.state, review ? 'review' : 'complete');
  }
});
