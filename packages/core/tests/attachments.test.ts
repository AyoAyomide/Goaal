import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readFile, writeFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from './old-goals.ts';
import { createAttachment, MAX_IMAGE_BYTES } from '../src/shared/attachments.ts';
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
  assert.deepEqual(await readFile(join(directory, 'attachments', stored.sha256!)), Buffer.from(png, 'base64'));
  assert.ok(!(await readFile(file, 'utf8')).includes(png));
  assert.equal(backup.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![1].content, png);
  assert.notEqual(copiedTask.attachments![0].id, attachment.id);
  await cli('attachment', 'remove', task.id, attachment.id);
  assert.equal((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.length, 1);
  assert.equal(await readFile(join(directory, 'script.py'), 'utf8'), script);
});

test('MCP can attach/read scripts and return image content to agents', async t => {
  const { task, cli, mcp } = await fixture(t);
  const client = await mcp();
  const call = async (name: string, args: Record<string, unknown>) => (await client.call(name, args)).result!;
  const added = await call('add_attachment', { targetId: task.id, name: 'example.js', content: 'const x = "<script>";\n' });
  assert.notEqual(added.isError, true, added.content[0]?.text);
  const read = await cli<{ attachment: Attachment }>('attachment', 'read', task.id, (added.structuredContent as { attachment: Attachment }).attachment.id);
  assert.equal(read.attachment.content, 'const x = "<script>";\n');
  const image = await call('add_attachment', { targetId: task.id, name: 'pixel.png', encoding: 'base64', content: png });
  const response = await call('get_attachment', { targetId: task.id, attachmentId: (image.structuredContent as { attachment: Attachment }).attachment.id });
  assert.equal((response.content.find(item => item.type === 'image') as { data?: string }).data, png);
  assert.equal((response.structuredContent as { attachment: Attachment }).attachment.mime, 'image/png');
});

test('invalid, binary, oversized, and forged attachments cannot overwrite workspace data', async t => {
  const { directory, cli, task, tool, file, saved, api } = await fixture(t);
  const before = await readFile(file, 'utf8');
  for (const args of [
    { name: '../file.md', content: 'text' }, { name: 'image.svg', content: '<svg/>' },
    { name: 'bad.png', content: btoa('not a PNG'), encoding: 'base64' },
    { name: 'bad.md', content: 'binary\0text' },
    { name: 'big.md', content: 'x'.repeat(256 * 1024 + 1) },
  ]) await assert.rejects(tool('add_attachment', { targetId: task.id, ...args }));
  await writeFile(join(directory, 'bad.py'), new Uint8Array([255, 254, 0]));
  await assert.rejects(cli('attachment', 'add', task.id, join(directory, 'bad.py')));
  const database = await saved();
  const valid = createAttachment({ name: 'plan.md', content: '# Hello' });
  database.workspace.tabs[0].tree.attachments = [{ ...valid, kind: 'image', mime: 'text/html' }];
  assert.equal((await api('PUT', 'workspace', database)).status, 400);
  assert.equal(await readFile(file, 'utf8'), before);
  const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);
  await writeFile(join(directory, 'huge.png'), oversized);
  await assert.rejects(cli('attachment', 'add', task.id, join(directory, 'huge.png')), /too large/);
  await assert.rejects(cli('attachment', 'add', task.id, join(directory, 'missing.md')), /File not found: .*missing\.md/);
  await assert.rejects(cli('attachment', 'add', task.id, directory), /is a folder, not a file\./);
});

test('parallel file attachments survive concurrent CLI processes', async t => {
  const { directory, task, cli } = await fixture(t);
  await writeFile(join(directory, 'one.md'), '# One');
  await writeFile(join(directory, 'two.sh'), '#!/bin/sh\necho two\n');
  await Promise.all(['one.md', 'two.sh'].map(file => cli('attachment', 'add', task.id, join(directory, file))));
  assert.deepEqual((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.map(file => file.name).sort(), ['one.md', 'two.sh']);
});

test('older inline images move to files on the next save, and unused files are cleaned up after a day', async t => {
  const { directory, goal, task, file: marker, tool, mcp, read, stop } = await fixture(t);
  // Saves the goal without a change that is kept in its history.
  let folded = false;
  const save = async () => { folded = !folded; await tool('set_collapsed', { nodeId: goal.rootId, collapsed: folded }); };
  const image64 = async () => {
    const { content, structuredContent } = (await (await mcp()).call('get_attachment', { targetId: task.id, attachmentId: inline.id })).result!;
    return { ...structuredContent.attachment, content: (content.find(part => part.type === 'image') as { data?: string } | undefined)?.data };
  };
  const saved = await read();
  const inline = createAttachment({ name: 'old.png', content: png, encoding: 'base64' });
  saved.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments = [inline];
  await stop();
  await writeFile(marker, JSON.stringify(saved));

  await tool('list_attachments', { targetId: task.id });
  await save();
  const [image] = (await tool<{ attachments: Attachment[] }>('list_attachments', { targetId: task.id })).attachments;
  assert.equal(image.id, inline.id);
  const file = join(directory, 'attachments', image.sha256!);
  assert.deepEqual(await readFile(file), Buffer.from(png, 'base64'));
  const { sha256: _sha256, ...same } = await image64();
  assert.deepEqual(same, inline);

  // A lost image file keeps its record in backups instead of failing the export.
  await rm(file);
  const backup = await read();
  assert.equal(backup.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![0].sha256, image.sha256);
  await assert.rejects(tool('get_attachment', { targetId: task.id, attachmentId: inline.id }), /missing/);
  await writeFile(file, Buffer.from(png, 'base64'));

  await tool('remove_attachment', { targetId: task.id, attachmentId: inline.id });
  assert.deepEqual(await readFile(file), Buffer.from(png, 'base64'), 'recently used files are kept');
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(file, old, old);
  await save();
  assert.deepEqual(await readFile(file), Buffer.from(png, 'base64'), 'an image is kept for a day after it stops being used');
  const record = join(directory, 'attachments', 'unused.json');
  const unused = JSON.parse(await readFile(record, 'utf8')) as Record<string, number>;
  assert.ok(unused[image.sha256!], 'the time it became unused is recorded');
  await writeFile(record, JSON.stringify({ [image.sha256!]: old.getTime() }));
  await save();
  assert.deepEqual(await readFile(file), Buffer.from(png, 'base64'), 'the earlier goal version still needs its image');
  // Once the history is gone, the normal cleanup rule applies.
  sql(directory, 'DELETE FROM versions WHERE goal_id = ?', goal.tabId);
  await writeFile(record, JSON.stringify({ [image.sha256!]: old.getTime() }));
  await save();
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
