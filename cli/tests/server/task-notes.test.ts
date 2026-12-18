import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checklistStats, combinedProgress, formatNotes, parseNotes, setAllChecks } from '../../../app/src/task-notes.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../bin/goaal.ts', import.meta.url));

test('notes parse into bullets and checkboxes, and ticked boxes count toward progress', () => {
  const notes = '- Why this matters\n- [x] Draft\n\n* [ ] Review\nplain sentence';
  assert.deepEqual(parseNotes(notes), [
    { type: 'bullet', done: false, text: 'Why this matters' },
    { type: 'check', done: true, text: 'Draft' },
    { type: 'check', done: false, text: 'Review' },
    { type: 'bullet', done: false, text: 'plain sentence' },
  ]);
  assert.equal(formatNotes(parseNotes(notes)), '- Why this matters\n- [x] Draft\n- [ ] Review\n- plain sentence');
  assert.deepEqual(checklistStats(notes), { done: 1, total: 2 });
  assert.equal(combinedProgress({ notes }, []), 50);
  assert.equal(combinedProgress({ notes }, [100]), 67);
  assert.equal(combinedProgress({ notes: '- only bullets' }, []), null);
  assert.equal(setAllChecks(notes, true).match(/\[x\]/g)!.length, 2);
});

test('the CLI edits notes and checkbox progress rolls up to the goal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-notes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);

  await cli('goal', 'create', 'Notes goal', '--template', 'blank');
  const task = (await cli('task', 'add', 'Leaf task', '--tab', 'id_1')).added.shortId;
  await cli('task', 'note', 'add', task, 'Context sentence');
  await cli('task', 'note', 'add', task, 'First step', '--check');
  const added = await cli('task', 'note', 'add', task, 'Second step', '--check');
  assert.equal(added.items.length, 3);
  assert.equal(added.taskProgress, 0);

  const ticked = await cli('task', 'note', 'check', task, '2');
  assert.equal(ticked.taskProgress, 50);
  assert.ok(ticked.goalProgress > 0);
  await assert.rejects(cli('task', 'note', 'check', task, '1'), /bullet, not a checkbox/);

  const done = await cli('task', 'toggle', task, '--done');
  assert.equal(done.completed, true);
  const reopened = await cli('task', 'toggle', task, '--undone');
  assert.equal(reopened.completed, false);
  const cleared = await cli('task', 'note', 'set', task, '');
  assert.deepEqual(cleared.items, []);
  assert.equal(cleared.taskProgress, 0);
});
