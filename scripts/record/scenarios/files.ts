import { join } from 'node:path';
import type { Scenario } from '../scenario.ts';
import { ODD, PIXEL } from './goals.ts';

// Attachments, from MCP and from the command.
export async function files(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const { tabId } = await c.tool('create_goal', { title: 'Files' });
  const { added: { id } } = await c.tool('add_task', { title: 'Has files' });
  const add = async (args: Record<string, unknown>) => (await c.tool('add_attachment', { targetId: id, ...args }))?.attachment;
  const plan = await add({ name: 'plan.md', content: `# Plan\r\n\n${ODD.replace('\u0000', '')}\n` });
  await add({ name: 'zero.md', content: ODD });
  const pixel = await add({ name: 'Pixel é.png', content: PIXEL, encoding: 'base64' });
  await add({ targetId: tabId, name: 'same.PNG', content: PIXEL, encoding: 'base64' });
  await add({ name: 'run.sh', content: '#!/bin/sh\necho hi\n' });
  await add({ name: 'empty.md', content: '' });
  await add({ name: 'program.exe', content: 'x' });
  await add({ name: '../up.md', content: 'x' });
  await add({ name: 'not-an-image.png', content: Buffer.from('hello').toString('base64'), encoding: 'base64' });
  await add({ name: 'bad.png', content: '%%%', encoding: 'base64' });
  await add({ name: 'wrong.md', content: PIXEL, encoding: 'base64' });
  await add({ name: 'large.md', content: 'x'.repeat(256 * 1024 + 1) });
  await add({ targetId: 'gl_zzz9', name: 'lost.md', content: 'x' });
  await c.tool('list_attachments', { targetId: id });
  await c.tool('list_attachments', { targetId: tabId });
  await c.tool('get_attachment', { targetId: id, attachmentId: plan.id });
  await c.tool('get_attachment', { targetId: id, attachmentId: pixel.id });
  await c.tool('get_attachment', { targetId: id, attachmentId: 'attachment_missing' });
  await c.tool('export_workspace');
  await c.tool('remove_attachment', { targetId: id, attachmentId: plan.id });
  await c.tool('remove_attachment', { targetId: id, attachmentId: plan.id });

  // Not one that starts with a byte order mark: 1.5.0 on Bun can't open its goals after that. The
  // Rust version must keep such a file as it is (see docs/rust-migration.md).
  const text = c.file('notes é.md', '# Notes — é ✓\r\n');
  const image = c.file('pixel.png', Buffer.from(PIXEL, 'base64'));
  const added = await c.cli('attachment', 'add', id, text);
  const picture = await c.cli('attachment', 'add', id, image);
  await c.cli('attachment', 'add', id, c.file('broken.md', new Uint8Array([0xff, 0xfe, 0x00, 0xd8])));
  await c.cli('attachment', 'add', id, c.file('big.png', new Uint8Array(1024 * 1024 + 1)));
  await c.cli('attachment', 'add', id, join(c.home, 'missing.md'));
  await c.cli('attachment', 'list', id);
  await c.cli('attachment', 'read', id, added.attachment.id);
  await c.cli('attachment', 'read', id, added.attachment.id, '--raw');
  await c.cli('attachment', 'read', id, picture.attachment.id, '--raw');
  await c.cli('attachment', 'save', id, picture.attachment.id, join(c.home, 'copy.png'));
  await c.cli('attachment', 'save', id, picture.attachment.id, join(c.home, 'copy.png'));
  s.add({ do: 'file', on: c.name, name: 'copy.png', same: c.read('copy.png') === c.read('pixel.png') });
  await c.cli('attachment', 'remove', id, picture.attachment.id);
  await c.cli('attachment', 'remove', 'gl_zzz9', 'x');
  c.saveData();
}
