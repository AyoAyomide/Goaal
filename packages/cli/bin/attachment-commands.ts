import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createWorkspaceRepository } from '../../core/src/models/workspace-repository.ts';
import { callAttachmentTool } from '../../core/src/tools/attachment-tools.ts';
import type { Command } from 'commander';
import { userFile } from './parse.ts';
import type { InlineAttachment } from '../../core/src/tools/attachment-tools.ts';
import { attachmentFormat, attachmentBytes, MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from '../../core/src/shared/attachments.ts';

export function registerAttachmentCommands(program: Command) {
  const attachment = program.command('attachment').description('Attach, preview, download, or remove scripts, images, and Markdown on a goal/task');
  function call(name: 'get_attachment', args: Record<string, unknown>): Promise<{ nodeId: string; attachment: InlineAttachment }>;
  function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  function call(name: string, args: Record<string, unknown>) {
    return callAttachmentTool(createWorkspaceRepository(program.opts<{ dataDir?: string }>().dataDir), name, args);
  }
  const print = (result: unknown) => console.log(JSON.stringify(result, null, 2));
  attachment.command('add <targetId> <file>').description('Copy a file into a task or goal')
    .action(async (targetId: string, file: string) => {
      const { size } = await userFile(file);
      const name = basename(file);
      const format = attachmentFormat(name);
      if (size > (format.kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; text: 256 KB.');
      const bytes = await readFile(file);
      const content = format.encoding === 'base64' ? bytes.toString('base64') : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      print(await call('add_attachment', { targetId, name, content, encoding: format.encoding }));
    });
  attachment.command('list <targetId>').description('List the files on a goal or task').action(async (targetId: string) => print(await call('list_attachments', { targetId })));
  attachment.command('read <targetId> <attachmentId>').description('Read content and metadata as JSON; --raw prints text exactly')
    .option('--raw', 'Print script/Markdown text without JSON')
    .action(async (targetId: string, attachmentId: string, options: { raw?: boolean }) => {
      const result = await call('get_attachment', { targetId, attachmentId });
      if (!options.raw) return print(result);
      if (result.attachment.encoding !== 'utf8') throw new Error('Use attachment save to download an image.');
      process.stdout.write(result.attachment.content);
    });
  attachment.command('save <targetId> <attachmentId> <file>').description('Download original bytes to a new file; refuses to overwrite')
    .action(async (targetId: string, attachmentId: string, file: string) => {
      const { attachment } = await call('get_attachment', { targetId, attachmentId });
      await writeFile(file, attachmentBytes(attachment), { flag: 'wx', mode: 0o600 });
      print({ saved: file, size: attachment.size });
    });
  attachment.command('remove <targetId> <attachmentId>').description('Remove a file from a goal or task').action(async (targetId: string, attachmentId: string) => print(await call('remove_attachment', { targetId, attachmentId })));
}
