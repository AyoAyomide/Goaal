import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from './old-goals.ts';
import type { Attachment, GoalNode, Workspace } from '../src/shared/types.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=';

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'attachments' });
  const { cli } = one;
  const raw = async (...args: string[]) => (await one.run(args)).out;
  const goal = await cli<{ tabId: string; rootId: string }>('goal', 'create', 'Attachment goal');
  const { added: task } = await cli<{ added: GoalNode }>('task', 'add', 'Attachment task');
  return { ...one, file: join(one.directory, 'workspace.json'), raw, goal, task };
}

const imagePath = (directory: string, sha256: string): string => join(directory, 'files', sql(directory, 'SELECT workspace_id FROM files WHERE sha256 = ?', sha256)[0]!.workspace_id as string, sha256);

test('CLI attaches exact text and image bytes to goals/tasks; backups and downloads preserve files', async t => {
  const { directory, cli, raw, goal, task, file, saved: read } = await fixture(t);
  const script = '\uFEFF# A script\r\nif True:\r\n\tprint("Hello 🌍")\r\n';
  await writeFile(join(directory, 'script.py'), script);
  const { attachment } = await cli<{ attachment: Attachment }>('attachment', 'add', task.shortId!, join(directory, 'script.py'));
  assert.equal(attachment.language, 'python');
  assert.equal(attachment.content, undefined);
  assert.equal(await raw('attachment', 'read', task.id, attachment.id, '--raw'), script);
  const markdown = '# A plan\n\n- Keep data\n\n```js\nconst answer = 42;\n```\n';
  await writeFile(join(directory, 'plan.md'), markdown);
  await cli('attachment', 'add', goal.tabId, join(directory, 'plan.md'));
  await writeFile(join(directory, 'pixel.png'), Buffer.from(png, 'base64'));
  const image = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'pixel.png'));
  const output = join(directory, 'download.png');
  await cli('attachment', 'save', task.id, image.attachment.id, output);
  assert.deepEqual(await readFile(output), Buffer.from(png, 'base64'));
  await assert.rejects(cli('attachment', 'save', task.id, image.attachment.id, output), /EEXIST/);
  assert.equal((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.length, 2);
  const backup = await cli<{ workspace: Workspace }>('export');
  await writeFile(join(directory, 'backup.json'), JSON.stringify(backup));
  await cli('import', join(directory, 'backup.json'));
  const saved = await read();
  const copy = saved.workspace.tabs[1].tree;
  assert.equal(copy.attachments![0].content, markdown);
  const copiedTask = copy.children!.find(node => node.title === task.title)!;
  assert.equal(copiedTask.attachments![0].content, script);
  // Images are files named by their SHA-256; the backup's copy shares the original's file.
  const stored = copiedTask.attachments![1];
  assert.equal(stored.content, undefined);
  assert.match(stored.sha256!, /^[a-f0-9]{64}$/);
  assert.equal(saved.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![1].sha256, stored.sha256);
  assert.deepEqual(await readFile(imagePath(directory, stored.sha256!)), Buffer.from(png, 'base64'));
  assert.ok(!(await readFile(file, 'utf8')).includes(png));
  assert.equal(backup.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![1].content, png);
  assert.notEqual(copiedTask.attachments![0].id, attachment.id);
  await cli('attachment', 'remove', task.id, attachment.id);
  assert.equal((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.length, 1);
  assert.equal(await readFile(join(directory, 'script.py'), 'utf8'), script);
});
