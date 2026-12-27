import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checklistStats, combinedProgress, noteChecks, setAllChecks, setCheck } from '../src/shared/task-notes.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));

test('checkboxes in plain text and Markdown count toward progress', () => {
  const notes = '# Plan\n\nWhy this matters.\n- [x] Draft\n  * [ ] Review\n1. [X] Publish\n> - [ ] Quoted\n[ ] no dash\n- [x](link)\n\n```md\n- [ ] in code\n```\n- a bullet';
  assert.deepEqual(noteChecks(notes), [
    { item: 1, done: true, text: 'Draft' }, { item: 2, done: false, text: 'Review' }, { item: 3, done: true, text: 'Publish' },
    { item: 4, done: false, text: 'Quoted' }, { item: 5, done: false, text: 'no dash' },
  ]);
  assert.deepEqual(checklistStats(notes), { done: 2, total: 5 });
  assert.equal(combinedProgress({ notes }, []), 40);
  assert.equal(combinedProgress({ notes: '- [x] a\n- [ ] b' }, [100]), 67);
  assert.equal(combinedProgress({ notes: 'only text' }, []), null);
  // Ticking changes that one box and nothing else.
  assert.equal(setCheck(notes, 2, true), notes.replace('* [ ] Review', '* [x] Review'));
  assert.deepEqual(checklistStats(setAllChecks(notes, true)), { done: 5, total: 5 });
  assert.ok(setAllChecks(notes, true).includes('- [ ] in code'));
  // Inline code written with three backticks does not open a code block.
  assert.equal(noteChecks('```npm test```\n- [ ] Run it').length, 1);
});

test('the CLI edits notes and checkbox progress rolls up to the goal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-notes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);

  const { tabId } = await cli('goal', 'create', 'Notes goal', '--template', 'blank');
  const task = (await cli('task', 'add', 'Leaf task', '--tab', tabId)).added.shortId;
  await cli('task', 'note', 'add', task, 'Context sentence');
  await cli('task', 'note', 'add', task, 'First step', '--check');
  const added = await cli('task', 'note', 'add', task, 'Second step', '--check');
  assert.equal(added.items.length, 2);
  const { tree } = await cli('export').then(result => ({ tree: JSON.stringify(result) }));
  assert.ok(tree.includes(JSON.stringify('Context sentence\n\n- [ ] First step\n- [ ] Second step')));
  assert.equal(added.taskProgress, 0);

  const ticked = await cli('task', 'note', 'check', task, '1');
  assert.equal(ticked.taskProgress, 50);
  assert.ok(ticked.goalProgress > 0);
  await assert.rejects(cli('task', 'note', 'check', task, '3'), /has 2 checkbox/);
  for (const item of ['first', '0']) await assert.rejects(cli('task', 'note', 'check', task, item), /Item must be a checkbox number, 1 or more\./);

  const done = await cli('task', 'toggle', task, '--done');
  assert.equal(done.completed, true);
  const reopened = await cli('task', 'toggle', task, '--undone');
  assert.equal(reopened.completed, false);
  const cleared = await cli('task', 'note', 'set', task, '');
  assert.deepEqual(cleared.items, []);
  assert.equal(cleared.taskProgress, 0);
});
