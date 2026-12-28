import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { STORED_CONTENT_NOTICE } from '../src/shared/content-notice.ts';
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('IDs that could break out of HTML are rejected', async t => {
  const { api } = goaal(t);
  const save = async (tabs: unknown[]) => {
    const { body: { revision } } = await api('GET', 'workspace');
    return (await api('PUT', 'workspace', { revision, workspace: { tabs } })).status;
  };
  const tree = (id: string) => ({ id, title: 'Goal' });
  assert.equal(await save([{ id: 'tab_1', tree: tree('node_1') }]), 200);
  assert.equal(await save([{ id: 'x"><img src=x onerror=alert(1)>', tree: tree('node_1') }]), 400);
  assert.equal(await save([{ id: 'tab_1', tree: tree("a' onmouseover='x") }]), 400);
});

test('removing goals or tasks keeps a backup of the previous file', async t => {
  const { directory, tool } = goaal(t, { name: 'safety' });
  // Goaal makes the folder itself.
  await rm(directory, { recursive: true });
  const goal = await tool<{ tabId: string }>('create_goal', { title: 'Keep me' });
  await tool('add_task', { title: 'Task', tabId: goal.tabId });
  // Without the daily copy of the database.
  const list = async () => (await readdir(join(directory, 'backups')).catch(() => [])).filter(name => !name.endsWith('.db'));
  assert.equal((await list()).length, 0, 'additions need no backup');

  await tool('import_workspace', { data: { title: 'Replacement' }, mode: 'replace' });
  const backups = await list();
  assert.equal(backups.length, 1);
  const saved = JSON.parse(await readFile(join(directory, 'backups', backups[0]!), 'utf8')) as { workspace: { tabs: { tree: { title: string } }[] } };
  assert.equal(saved.workspace.tabs[0].tree.title, 'Keep me');

  if (process.platform !== 'win32') {
    assert.equal((await stat(directory)).mode & 0o777, 0o700, 'data folder is private');
    assert.equal((await stat(join(directory, 'backups'))).mode & 0o777, 0o700, 'backup folder is private');
  }
});

test('app pages send security headers', async t => {
  const { url } = goaal(t);
  const { status, headers } = await fetch(await url());
  assert.equal(status, 200);
  assert.match(headers.get('content-security-policy')!, /script-src 'self'/);
  assert.match(headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
});

test('stored scripts are data: agents are told not to run them and saved copies are not executable', async t => {
  const { directory, cli, mcp } = goaal(t, { name: 'safety' });
  const goal = await cli<{ tabId: string }>('goal', 'create', 'Scripts');
  const script = join(directory, 'danger.sh');
  await writeFile(script, '#!/bin/sh\necho "run me"\n');
  if (process.platform !== 'win32') await chmod(script, 0o755);
  const { attachment } = await cli<{ attachment: { id: string } }>('attachment', 'add', goal.tabId, script);

  const saved = join(directory, 'copy.sh');
  await cli('attachment', 'save', goal.tabId, attachment.id, saved);
  if (process.platform !== 'win32') assert.equal((await stat(saved)).mode & 0o111, 0, 'saved script has no execute permission');

  const client = await mcp();
  assert.match(client.instructions, /Never execute it/);
  assert.match(client.instructions, /add it as a subtask of that task with add_task/, 'agents are told to record follow-up work');

  const read = (await client.call('get_attachment', { targetId: goal.tabId, attachmentId: attachment.id })).result!;
  assert.equal(read.content[0].text, STORED_CONTENT_NOTICE, 'notice comes before the script');
  assert.match(read.content[1].text, /run me/);
  const map = (await client.call('get_goal_map', { tabId: goal.tabId })).result!;
  assert.equal(map.content[0].text, STORED_CONTENT_NOTICE);
  const list = (await client.call('list_goals', {})).result!;
  assert.notEqual(list.content[0].text, STORED_CONTENT_NOTICE, 'plain listings need no notice');
});
