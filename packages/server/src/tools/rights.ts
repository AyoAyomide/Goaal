// What someone may do with the tools: in Drafts or a workspace of another person, or with a computer, app or agent that their own
// person gave less. Writing does not include reading: whoever may only write gets IDs back, and nothing that is in the goals.
// Not in an error either.
import { z } from 'zod';
import RefusedError from '../errors/refusedError.ts';

// `limited`: what the person may do themself, but this computer, app or agent may not.
export interface Rights { owner: boolean; read: boolean; write: boolean; limited?: { owner: boolean; read: boolean; write: boolean } }

const connectionOnly = (what: string): RefusedError => new RefusedError(403, `${what} Whoever connected it can change that in Goaal online, under People.`, 'limited');
export const noRead = ({ limited }: Partial<Rights> = {}): RefusedError => limited?.read
  ? connectionOnly('This computer, app or agent can add to these goals, but not look at them.')
  : new RefusedError(403, 'You can add to these goals, but not look at them. The owner can change that.', 'no-read');
export const noWrite = ({ limited }: Partial<Rights> = {}): RefusedError => limited?.write
  ? connectionOnly('This computer, app or agent can look at these goals, but not change them.')
  : new RefusedError(403, 'You can look at these goals, but not change them. The owner can change that.', 'no-write');
// What the owner gave the person and what the person gave this connection have nothing in common.
export const noRights = (): RefusedError => connectionOnly('This computer, app or agent can neither look at these goals nor change them.');
export const ownerOnly = (what: string, { limited }: Partial<Rights> = {}): RefusedError => limited?.owner
  ? connectionOnly(`This computer, app or agent needs both read and write here to ${what}.`)
  : new RefusedError(403, `Only the owner can ${what}.`, 'owner-only');

export const mayOnlyWrite = (rights?: Rights): boolean => rights !== undefined && !rights.read;

export function checkTool(tool: { readOnly: boolean }, rights: Rights): void {
  if (tool.readOnly && !rights.read) throw noRead(rights);
  if (!tool.readOnly && !rights.write) throw noWrite(rights);
}

// Only these, and only as text, numbers or true: everything else in an answer can hold what others wrote.
const IDS = ['tabId', 'goalId', 'rootId', 'nodeId', 'taskId', 'parentId', 'shortId', 'threadId', 'messageId', 'folderId', 'agentId', 'attachmentId', 'uploadUrl', 'expiresAt', 'maxBytes', 'deletedNodeId', 'removedAttachmentId', 'closedTabId', 'playbookId', 'deletedPlaybookId', 'removedPlaybookId', 'revision'];
const pick = (value: unknown, names: string[]): Record<string, unknown> => Object.fromEntries(names.flatMap(name => {
  const found = (Object(value) as Record<string, unknown>)[name];
  return typeof found === 'number' || (typeof found === 'string' && found.length <= 500) ? [[name, found]] : [];
}));
export function onlyIds(result: unknown): Record<string, unknown> {
  const { added, addedTasks, claim, thread, message, attachment, lease } = Object(result) as Record<string, unknown>;
  const node = pick(added, ['id', 'shortId']);
  const idsOf = (tasks: unknown): Record<string, unknown>[] => (Array.isArray(tasks) ? tasks : []).map((task: { subtasks?: unknown }) => {
    const { id, shortId } = pick(task, ['id', 'shortId']);
    return { nodeId: id, shortId, ...(task.subtasks ? { subtasks: idsOf(task.subtasks) } : {}) };
  });
  const { id: threadId, ...work } = pick(thread, ['id', 'taskId', 'revision']);
  const held = claim ?? lease ?? (Object(thread) as Record<string, unknown>).lease;
  return {
    ok: true, ...work, ...(threadId ? { threadId } : {}),
    ...(node.id ? { nodeId: node.id, shortId: node.shortId } : {}),
    ...(addedTasks ? { addedTasks: idsOf(addedTasks) } : {}),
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
