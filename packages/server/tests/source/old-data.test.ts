// Reads what every older Goaal saved, without changing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openVersion } from '../../src/models/goal-versions.ts';
import { layoutOf, readOldData } from '../../src/models/old-data/read-old-data.ts';
import { writeGoaal20, writeOldChats, writeOldGoals } from '../old-goals.ts';
import { folder } from '../program.ts';
import type { Attachment, GoalNode } from '../../src/shared/types.ts';

const node = (id: string, title: string) => ({ id, title, completed: false, collapsed: false, deadline: null, children: [] });

test('everything that Goaal 2.0 saved is read', async t => {
  const directory = folder(t, 'old');
  const { answers } = await writeGoaal20(directory);
  const data = (await readOldData(directory))!;
  assert.equal(await layoutOf(directory), 'database');
  assert.equal(data.index.revision, answers.revision);
  // As text: also the order of the fields.
  assert.equal(JSON.stringify(data.tabs), JSON.stringify(answers.workspace.tabs));
  assert.deepEqual(data.deleted.map(goal => goal.tree.title), ['Old idea']);
  assert.deepEqual(data.problems, []);
  for (const [goalId, versions] of Object.entries(answers.history)) {
    const mine = data.versions.filter(version => version.goalId === goalId).reverse();
    assert.deepEqual(mine.map(version => version.id), (versions as { id: string }[]).map(version => version.id));
    assert.equal((await openVersion(mine[0]!.goal)).id, goalId);
  }
  const said = data.chats.flatMap(chat => chat.threads).flatMap(thread => thread.messages.map(message => message.body));
  assert.equal(said.filter(body => body === 'Yes, go on.').length, 1);
  assert.equal(data.chats.flatMap(chat => chat.threads).filter(thread => thread.lease).length, 2);
});

test('goals and chats of Goaal 1.4 are read, and a damaged chat file is named and does not stop the rest', async t => {
  const directory = folder(t, 'old');
  const from = folder(t, 'from');
  await writeGoaal20(from);
  const saved = (await readOldData(from))!;
  await writeOldGoals(directory, saved.tabs, 40);
  for (const chat of saved.chats.filter(chat => chat.threads.length)) {
    const parent = saved.deleted.some(goal => goal.id === chat.goalId) ? 'deleted' : 'goals';
    await writeOldChats(join(directory, parent, chat.goalId), chat.goalId, chat.threads);
  }
  const data = (await readOldData(directory))!;
  assert.equal(await layoutOf(directory), 'files');
  assert.equal(JSON.stringify(data.tabs), JSON.stringify(saved.tabs));
  assert.deepEqual(data.chats.flatMap(chat => chat.threads).map(thread => thread.messages).sort(), saved.chats.flatMap(chat => chat.threads).map(thread => thread.messages).sort());

  const [first] = saved.tabs;
  await writeFile(join(directory, 'goals', first!.id, 'messages.jsonl'), '{broken\n{}\n');
  const damaged = (await readOldData(directory))!;
  assert.equal(damaged.tabs.length, saved.tabs.length);
  assert.equal(damaged.problems.length, 1);
  assert.match(damaged.problems[0]!, new RegExp(first!.id));
});

test('a backup copied over workspace.json replaces the goals, and the others count as deleted', async t => {
  const directory = folder(t, 'old');
  const { answers } = await writeGoaal20(directory);
  const [kept, other] = answers.workspace.tabs;
  await writeFile(join(directory, 'workspace.json'), JSON.stringify({ revision: 2, workspace: { tabs: [kept] } }));
  const data = (await readOldData(directory))!;
  assert.equal(await layoutOf(directory), 'single');
  assert.ok(data.index.revision > answers.revision);
  assert.deepEqual(data.tabs.map(tab => tab.id), [kept!.id]);
  assert.ok(data.deleted.some(goal => goal.id === other!.id && goal.tree.title === other!.tree.title));
  assert.ok(data.chats.some(chat => chat.goalId === other!.id));
});

test('an old goal gets its task IDs, and a page that is open reads it again', async t => {
  const directory = folder(t, 'old');
  await writeOldGoals(directory, [{ id: 'tab_a', tree: { ...node('id_a', 'A'), children: [node('id_b', 'B')] } }], 5);
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId: 'tab_a', key: 'secret' }] }));
  const { index, tabs: [{ tree }] } = (await readOldData(directory))! as { index: any; tabs: any };
  assert.match(tree.children[0].shortId, /^gl_/);
  assert.equal(tree.sharedIds, true);
  assert.equal(index.revision, 6);
  assert.equal(index.goals[0].changed, 6);
});

test('goals that are missing, damaged or from a newer Goaal stop the move', async t => {
  const directory = folder(t, 'old');
  assert.equal(await readOldData(directory), null);
  await writeGoaal20(directory);
  await rm(join(directory, 'goaal.db'));
  await assert.rejects(readOldData(directory), /Missing database/);
  await writeFile(join(directory, 'workspace.json'), '{broken');
  await assert.rejects(readOldData(directory), /Invalid workspace file/);
  await writeFile(join(directory, 'workspace.json'), JSON.stringify({ format: 'goaal-workspace-index', version: 9 }));
  await assert.rejects(readOldData(directory), /Update Goaal/);
  await writeOldGoals(directory, [{ id: 'tab_a', tree: node('id_a', 'A') }]);
  await rm(join(directory, 'goals', 'tab_a', 'goal.json'));
  await assert.rejects(readOldData(directory), /Missing goal file/);
  await mkdir(join(directory, 'goals', 'tab_a'), { recursive: true });
  await writeFile(join(directory, 'goals', 'tab_a', 'goal.json'), '{}');
  await assert.rejects(readOldData(directory), /Invalid goal file/);
  assert.equal(await readFile(join(directory, 'goals', 'tab_a', 'goal.json'), 'utf8'), '{}');
});

test('a text file that Goaal 1.5.0 saved without its byte order mark gets it back', async t => {
  const directory = folder(t, 'old');
  await writeGoaal20(directory);
  const database = new DatabaseSync(join(directory, 'goaal.db'));
  // The size still counts the mark, which takes 3 bytes.
  try { database.exec("UPDATE attachments SET details = json_set(details, '$.size', json_extract(details, '$.size') + 3) WHERE content IS NOT NULL"); }
  finally { database.close(); }
  const files = (tree: GoalNode): Attachment[] => [...tree.attachments ?? [], ...(tree.children ?? []).flatMap(files)];
  const texts = (await readOldData(directory))!.tabs.flatMap(tab => files(tab.tree)).filter(file => file.content !== undefined);
  assert.ok(texts.length > 0);
  for (const file of texts) assert.equal(file.content!.charCodeAt(0), 0xFEFF, file.name);
});
