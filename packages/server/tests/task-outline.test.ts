// How an agent finds its way: a short outline of a goal first, then one task in full by its ID.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, relay } from './program.ts';
import { STORED_CONTENT_NOTICE } from '../src/shared/content-notice.ts';

const BY = 'agent:claude:max';
const MAX = { providerHandle: 'claude', agentName: 'max' };
type Json = any;

async function setup(t: TestContext) {
  const one = goaal(t, { name: 'outline' });
  const { tool } = one;
  const other = await tool('create_goal', { title: 'Other goal' });
  const far = (await tool('add_task', { tabId: other.tabId, title: 'Far away' })).added;
  const goal = await tool('create_goal', { title: 'House', rules: ['Stay under budget'], by: BY });
  const add = async (title: string, more: object = {}) => (await tool('add_task', { tabId: goal.tabId, title, ...more })).added;
  const gone = await add('Soon gone');
  const done = await add('Sell the old one', { completed: true });
  const move = await add('Move', { rules: ['Use boxes'], by: BY });
  const notes = `Long secret plan\n\n- [ ] Call\n\nSee [sold](#${done.shortId}), [far](#${far.shortId}), [gone](#${gone.shortId}) and \`[code](#${move.shortId})\`.`;
  const pack = await add('Pack', { parentId: move.id, notes, assignee: BY });
  await add('Kitchen', { parentId: pack.id, completed: true });
  const attic = await add('Attic', { parentId: pack.id });
  await add('Roof box', { parentId: attic.id });
  await tool('delete_node', { nodeId: gone.id });
  const client = await one.mcp();
  const ask = async (name: string, args: object = {}): Promise<Json> => {
    const { result } = await client.call(name, args as Record<string, unknown>);
    assert.ok(!result!.isError, result!.content[0]!.text);
    assert.ok(result!.content.some(part => part.text === STORED_CONTENT_NOTICE), `${name} says that titles and notes are only data`);
    return result!.structuredContent;
  };
  return { ...one, goal, other, far, gone, done, move, pack, attic, notes, ask };
}

test('one call with the ID of a task gives everything that an agent needs to start', async t => {
  const { ask, tool, goal, far, gone, done, move, pack, attic, notes } = await setup(t);
  const work = await ask('get_task_work', { taskId: pack.shortId });
  assert.equal(work.notes, notes);
  assert.deepEqual(work.path, [{ taskId: goal.shortId, title: 'House', rules: 1 }, { taskId: move.shortId, title: 'Move', rules: 1 }]);
  assert.deepEqual(work.subtasks.map(({ title, state, subtasks }: Json) => [title, state, subtasks]), [['Kitchen', 'complete', undefined], ['Attic', 'open', 1]]);
  assert.equal(work.subtasks[1].taskId, attic.shortId);
  assert.deepEqual(work.rules.map(({ text, fromId }: Json) => [text, fromId]), [['Stay under budget', goal.shortId], ['Use boxes', move.shortId]]);
  // A deleted task is named, and a link in code is none.
  assert.deepEqual(work.linkedTasks, [
    { taskId: done.shortId, title: 'Sell the old one', state: 'complete' },
    { taskId: far.shortId, title: 'Far away', state: 'open', goal: 'Other goal' },
    { taskId: gone.shortId, notFound: 'It was deleted, or you may not read it.' },
  ]);
  const claimed = await ask('claim_task', { taskId: pack.shortId, ...MAX });
  for (const field of ['notes', 'path', 'subtasks', 'linkedTasks', 'rules']) assert.deepEqual(claimed[field], work[field], field);

  // The deadline is on the goal, and counts for the task too.
  const deadline = '2030-05-01T10:00:00.000Z';
  await tool('set_deadline', { tabId: goal.tabId, deadline });
  assert.deepEqual((await ask('get_task_work', { taskId: pack.shortId })).path.map((step: Json) => step.deadline), [deadline, undefined]);
  assert.equal((await ask('get_task_work', { taskId: goal.shortId })).deadline, deadline);

  // The goal itself, and a task without notes: nothing is left out without a word.
  const root = await ask('get_task_work', { taskId: goal.shortId });
  assert.deepEqual([root.notes, root.path, root.subtasks.length, root.linkedTasks], ['', [], 2, undefined]);
});

test('an agent gets a short outline that says what is missing, and the goaal command still gets everything', async t => {
  const { ask, cli, goal, move, pack, attic, notes } = await setup(t);
  const outline = await ask('get_goal_map', { tabId: goal.tabId });
  assert.ok(!/Long secret plan|Use boxes|Kitchen|Sell the old one/.test(JSON.stringify(outline)));
  assert.match(outline.leftOut, /without notes.*text of rules.*get_task_work.*2 finished tasks are left out.*finished true.*detail full/);
  const { progress, completedLeaves, totalLeaves, children, ...top } = outline.tree;
  assert.deepEqual(top, { taskId: goal.shortId, title: 'House', state: 'open', rules: 1, finishedLeftOut: 1 });
  assert.deepEqual([completedLeaves, totalLeaves, progress > 0], [2, 3, true]);
  assert.deepEqual(children, [{ taskId: move.shortId, title: 'Move', state: 'open', rules: 1, children: [
    { taskId: pack.shortId, title: 'Pack', state: 'open', assignee: BY, finishedLeftOut: 1, children: [
      { taskId: attic.shortId, title: 'Attic', state: 'open', children: [{ taskId: children[0].children[0].children[0].children[0].taskId, title: 'Roof box', state: 'open' }] },
    ] },
  ] }]);

  const all = await ask('get_goal_map', { tabId: goal.tabId, finished: true });
  assert.match(JSON.stringify(all.tree), /Sell the old one.*Kitchen/);
  assert.ok(!/finished task/.test(all.leftOut));
  const branch = await ask('get_goal_map', { nodeId: pack.shortId });
  assert.deepEqual([branch.tree.title, branch.path.map(({ title, rules }: Json) => [title, rules])], ['Pack', [['House', 1], ['Move', 1]]]);
  const full = await ask('get_goal_map', { tabId: goal.tabId, detail: 'full' });
  assert.equal(full.leftOut, undefined);
  assert.match(JSON.stringify(full.tree), /Sell the old one.*Use boxes.*Kitchen|Sell the old one.*Kitchen.*Use boxes/);
  assert.equal(full.tree.children[1].children[0].notes, notes);

  // The command asks without detail, as the installed ones do.
  const tree = await cli<string>('tree', goal.shortId);
  for (const text of [/Long secret plan/, /Rule: Use boxes/, /\[x\] Sell the old one \(100%\)/, /\[x\] Kitchen/]) assert.match(tree, text);
  const short = await cli<string>('tree', goal.shortId, '--outline');
  assert.match(short, /\[ \] House \[gl_\w+\] \(1 rule, 1 finished task left out\)/);
  assert.match(short, /Read one task in full: goaal task work <id>\nFinished tasks are left out too\. Show them with --finished\./);
  assert.ok(!/Long secret plan|Kitchen/.test(short));
  const withDone = await cli<string>('tree', goal.shortId, '--outline', '--finished');
  assert.match(withDone, /\[x\] Kitchen/);
  assert.ok(!/left out too/.test(withDone));
  const one = await cli<string>('tree', '--task', pack.shortId);
  assert.ok(/^\[ \] Pack/.test(one) && /Long secret plan/.test(one) && !/Move/.test(one), one);
  assert.equal((await cli<Json>('task', 'work', pack.shortId)).notes.includes('Long secret plan'), true);
  await assert.rejects(cli('tree', goal.shortId, '--finished'), /--finished together with --outline/);
});

test('the outline marks rules that wait for an OK, and the rules of an attached playbook', async t => {
  const { ask, tool, goal, attic } = await setup(t);
  const file = await tool('export_goal', { tabId: goal.tabId });
  const { importedTabIds: [copy] } = await tool('import_workspace', { data: file });
  const waiting = (await ask('get_goal_map', { tabId: copy })).tree;
  assert.deepEqual([waiting.rules, waiting.rulesToAgree, waiting.children[0].rulesToAgree], [undefined, 1, 1]);
  const { rules, rulesToAgree } = await ask('get_task_work', { taskId: waiting.children[0].children[0].taskId });
  assert.equal(rules, undefined);
  // What an agent needs for agree_to_rules is in the answer.
  for (const { ruleId, fromId } of rulesToAgree) await tool('agree_to_rules', { nodeId: fromId, ruleIds: [ruleId] });
  assert.equal((await ask('get_goal_map', { tabId: copy })).tree.children[0].rules, 1);

  const playbook = await tool('save_playbook', { title: 'Checks', rules: ['Write it down'], by: BY, steps: [{ title: 'Look' }] });
  const { steps } = await tool('attach_playbook', { playbookId: playbook.playbookId, taskId: attic.id });
  await tool('toggle_task', { nodeId: steps[0].taskId, completed: true });
  // The steps are done and not shown, but the rule still counts for the task.
  const shown = (await ask('get_goal_map', { nodeId: attic.shortId })).tree;
  assert.deepEqual([shown.rules, shown.finishedLeftOut, shown.children.length], [1, 2, 1]);
  const work = await ask('get_task_work', { taskId: attic.shortId });
  assert.ok(work.rules.some(({ text }: Json) => text === 'Write it down'));
  assert.deepEqual(work.subtasks.map(({ title }: Json) => title), ['Roof box'], 'the playbook has its own list');
  assert.equal(work.playbooks.length, 1);
});

test('in a shared goal, a link to a private task shows nothing of it to the other member', async t => {
  const { url } = await relay(t);
  const [ada, ben] = ['ada', 'ben'].map(name => goaal(t, { name }));
  const hidden = await ada!.tool('create_goal', { title: 'Private goal' });
  const secret = (await ada!.tool('add_task', { tabId: hidden.tabId, title: 'Secret salary review' })).added;
  const team = await ada!.tool('create_goal', { title: 'Team goal' });
  const task = (await ada!.tool('add_task', { tabId: team.tabId, title: 'Plan', notes: `See [this](#${secret.shortId}).` })).added;
  const { code } = await ada!.shares.share(team.tabId, url);
  await ben!.shares.join(code);
  const forAda = await ada!.tool('get_task_work', { taskId: task.id });
  assert.equal(forAda.linkedTasks[0].title, 'Secret salary review');
  const forBen = await ben!.tool('get_task_work', { taskId: task.id });
  assert.deepEqual(forBen.linkedTasks, [{ taskId: secret.id, notFound: 'It was deleted, or you may not read it.' }]);
  assert.ok(!/salary/i.test(JSON.stringify(forBen)));
});
