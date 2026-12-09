import { z } from 'zod';
import { resolveNodeId } from '../src/short-ids.js';
import { createAttachment, MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from '../src/attachments.js';

const targetId = z.string().min(1).describe('Goal tab ID, full task/root node ID, or short id_N.');
const attachmentId = z.string().min(1);
const define = (description, fields, readOnly = false, destructive = false) => ({ description, schema: z.object(fields).strict(), readOnly, destructive });
export const ATTACHMENT_TOOLS = {
  add_attachment: define('Attach a script, Markdown document, or image to a task/goal. Text uses utf8; PNG/JPEG/GIF/WebP images use base64. Files are stored with the workspace, never executed.', {
    targetId, name: z.string().min(1).max(255), content: z.string().max(4 * Math.ceil(MAX_IMAGE_BYTES / 3)), encoding: z.enum(['utf8', 'base64']).default('utf8'),
  }),
  list_attachments: define('List a task/goal’s attachments without their file contents.', { targetId }, true),
  get_attachment: define('Read an attachment, including exact UTF-8 text or base64 image content.', { targetId, attachmentId }, true),
  remove_attachment: define('Remove an attachment from a task/goal without changing the original file on disk.', { targetId, attachmentId }, false, true),
};

function target(workspace, value) {
  const goal = workspace?.tabs.find(tab => tab.id === value);
  if (goal) return goal.tree;
  const id = resolveNodeId(workspace, value);
  const find = node => node.id === id ? node : (node.children || []).map(find).find(Boolean);
  const node = workspace?.tabs.map(tab => find(tab.tree)).find(Boolean);
  if (!node) throw new Error(`Task or goal not found: ${value}`);
  return node;
}

export async function callAttachmentTool(repository, name, input) {
  const tool = ATTACHMENT_TOOLS[name];
  if (!tool) throw new Error(`Unknown attachment tool: ${name}`);
  const args = tool.schema.parse(input);
  const execute = workspace => {
    const node = target(workspace, args.targetId);
    const attachments = node.attachments || [];
    if (name === 'list_attachments') return { nodeId: node.id, attachments: attachments.map(({ content, ...metadata }) => metadata) };
    if (name === 'add_attachment') {
      if (attachments.length >= MAX_ATTACHMENTS) throw new Error(`A task or goal can have up to ${MAX_ATTACHMENTS} attachments.`);
      const attachment = createAttachment(args);
      node.attachments = [...attachments, attachment];
      const { content, ...metadata } = attachment;
      return { nodeId: node.id, attachment: metadata };
    }
    const attachment = attachments.find(item => item.id === args.attachmentId);
    if (!attachment) throw new Error('Attachment not found on this task or goal.');
    if (name === 'get_attachment') return { nodeId: node.id, attachment };
    node.attachments = attachments.filter(item => item.id !== attachment.id);
    return { nodeId: node.id, removedAttachmentId: attachment.id };
  };
  const result = await (tool.readOnly ? execute((await repository.read()).workspace) : repository.update(execute));
  return name === 'get_attachment' ? { ...result, attachment: await repository.attachments.inline(result.attachment) } : result;
}
