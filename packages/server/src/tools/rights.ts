// What someone may do with the tools in a workspace of another person. Writing does not include reading: whoever may only
// write gets IDs back, and nothing that is in the goals. Not in an error either.
import { z } from 'zod';
import RefusedError from '../errors/refusedError.ts';

export interface Rights { owner: boolean; read: boolean; write: boolean }

export const noRead = (): RefusedError => new RefusedError(403, 'You can add to these goals, but not look at them. The owner of the workspace can change that.', 'no-read');
export const noWrite = (): RefusedError => new RefusedError(403, 'You can look at these goals, but not change them. The owner of the workspace can change that.', 'no-write');
export const ownerOnly = (what: string): RefusedError => new RefusedError(403, `Only the owner of this workspace can ${what}.`, 'owner-only');

export const mayOnlyWrite = (rights?: Rights): boolean => rights !== undefined && !rights.read;

export function checkTool(tool: { readOnly: boolean }, { read, write }: Rights): void {
  if (tool.readOnly && !read) throw noRead();
  if (!tool.readOnly && !write) throw noWrite();
}

// Only these, and only as text, numbers or true: everything else in an answer can hold what others wrote.
const IDS = ['tabId', 'goalId', 'rootId', 'nodeId', 'taskId', 'parentId', 'shortId', 'threadId', 'messageId', 'folderId', 'agentId', 'attachmentId', 'uploadUrl', 'expiresAt', 'maxBytes', 'deletedNodeId', 'removedAttachmentId', 'closedTabId', 'tabCount', 'revision'];
const pick = (value: unknown, names: string[]): Record<string, unknown> => Object.fromEntries(names.flatMap(name => {
  const found = (Object(value) as Record<string, unknown>)[name];
  return typeof found === 'number' || (typeof found === 'string' && found.length <= 500) ? [[name, found]] : [];
}));
export function onlyIds(result: unknown): Record<string, unknown> {
  const { added, claim, thread, message, attachment, lease } = Object(result) as Record<string, unknown>;
  const node = pick(added, ['id', 'shortId']);
  const { id: threadId, ...work } = pick(thread, ['id', 'taskId', 'revision']);
  const held = claim ?? lease ?? (Object(thread) as Record<string, unknown>).lease;
  return {
    ok: true, ...work, ...(threadId ? { threadId } : {}),
    ...(node.id ? { nodeId: node.id, shortId: node.shortId } : {}),
    ...pick(result, IDS),
    ...(held ? { claim: pick(held, ['id', 'expiresAt']) } : {}),
    ...(message ? { messageId: pick(message, ['id']).id } : {}),
    ...(attachment ? { attachmentId: pick(attachment, ['id']).id } : {}),
  };
}

// An error can name a goal or a task. What was wrong with the question itself, and refusals without a title, may pass.
export function hiddenError(error: unknown): Error {
  if (error instanceof z.ZodError || (error instanceof RefusedError && !error.message.includes('"'))) return error;
  return new Error('This did not work. You can add to these goals but not look at them, so Goaal can not say why. Check the IDs that you passed.');
}
