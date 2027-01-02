import { z } from 'zod';
import { MAX_TEXT } from '../shared/limits.ts';

export const text = z.string().trim().min(1).max(MAX_TEXT);
export const identifier = z.string().trim().min(1).max(256);
export const timestamp = z.iso.datetime({ offset: true });
export const statusSchema = z.enum(['ready', 'in_progress', 'blocked', 'paused', 'done', 'cancelled']);
const MAX_CHECKPOINT_ITEMS = 200;
const strings = z.array(text).max(MAX_CHECKPOINT_ITEMS);
const artifact = z.object({ path: text, description: text }).strict();
export const contextSchema = z.object({
  // dataDirectory: only for goals on a person's own computer.
  projectRoot: text.nullable(), dataDirectory: text.optional(), branch: text.nullable(),
  baseCommit: text.nullable(), workingTreeSummary: text.nullable(), relatedFiles: z.array(artifact).max(MAX_CHECKPOINT_ITEMS),
}).strict();
export const checkpointFields = {
  throughMessageId: identifier, summary: text, completedSteps: strings, nextStep: text.nullable(),
  blockers: strings, decisions: strings,
  checks: z.array(z.object({ name: text, command: text.nullable(), result: z.enum(['passed', 'failed', 'not_run']), evidence: text }).strict()).max(MAX_CHECKPOINT_ITEMS),
  artifacts: z.array(artifact).max(MAX_CHECKPOINT_ITEMS),
  pendingOperations: z.array(z.object({ id: identifier, action: text, state: z.enum(['planned', 'started', 'confirmed', 'unknown']), evidence: text.nullable() }).strict()).max(MAX_CHECKPOINT_ITEMS),
};
// How a finishing agent answers the rules of its task.
export const ruleAnswersInput = z.array(z.object({
  ruleId: identifier, followed: z.boolean(), note: text.max(2000).describe('Your proof if you followed it, or the reason if you did not.'),
}).strict()).max(500).describe('Your answer to every rule of the task. Needed when it has rules.');
export const brokenRulesAccepted = z.boolean().optional().describe('Only for goals without a review step: true after your user accepted that a rule was not followed.');
export const checkpointInput = z.object({ ...checkpointFields, updatedAt: timestamp.optional() }).strict();
export const messageSchema = z.object({
  id: identifier, clientRequestId: identifier, sequence: z.number().int().positive(),
  author: z.object({ kind: z.enum(['user', 'agent', 'tool']), id: identifier }).strict(),
  type: z.enum(['request', 'progress', 'decision', 'question', 'answer', 'handoff', 'completion', 'error']),
  createdAt: timestamp, replyTo: identifier.nullable(), body: text,
}).strict();
const threadFields = {
  id: identifier, taskId: identifier, title: text, status: statusSchema, createdAt: timestamp,
  // No messageId: work on this task was started without a chat.
  request: z.object({ messageId: identifier.nullable(), objective: text, acceptanceCriteria: strings, constraints: strings }).strict(),
  context: contextSchema,
  lease: z.object({ id: identifier, agentId: identifier, heartbeatAt: timestamp, expiresAt: timestamp }).strict().nullable(),
  checkpoint: z.object({ ...checkpointFields, throughMessageId: identifier.nullable(), updatedAt: timestamp,
    // Once finished: the answer to each rule of the task (shared/task-rules.ts).
    rules: z.array(z.object({ ruleId: identifier, text, followed: z.boolean(), note: text }).strict()).optional(),
    // The ID of whoever set the status and the next step as they are now. Missing: the owner. Only in a workspace with other
    // people, and never shown: see person-view.ts.
    setBy: identifier.optional(),
  }).strict(),
};

// The work on one task: who does it, and how far it is. `revision` counts changes to its state, not
// its messages.
export const taskStatusSchema = z.object({
  ...threadFields,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  // When the status last changed on this computer. Missing when it never did.
  statusAt: timestamp.optional(),
  // Agents that may post: everyone who joined or claimed this chat.
  agents: z.array(z.object({ id: identifier, joinedAt: timestamp }).strict()),
}).strict();
// goals/<goal-id>/task-status.json of Goaal 1.4 or older.
export const statusFileSchema = z.object({
  format: z.literal('goaal-task-status'), version: z.literal(1), goalId: identifier, tasks: z.array(taskStatusSchema),
}).strict();
// One line of goals/<goal-id>/messages.jsonl of Goaal 1.4 or older.
export const messageLineSchema = messageSchema.extend({ taskId: identifier }).strict();

// chats.json, which held every goal's chats up to Goaal 1.0. Only read to move it over.
export const oldDatabaseSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().nonnegative(),
  threads: z.array(z.object({ ...threadFields, goalId: identifier, updatedAt: timestamp, messages: z.array(messageSchema).min(1) }).strict()),
}).strict();

export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type StatusFile = z.infer<typeof statusFileSchema>;
export type MessageLine = z.infer<typeof messageLineSchema>;
export type ChatMessage = z.infer<typeof messageSchema>;
// The work on one task, and its chat if it has one.
export type ChatThread = TaskStatus & { goalId: string; updatedAt: string; messages: ChatMessage[] };
export type ChatStatus = z.infer<typeof statusSchema>;
export type ChatContext = z.infer<typeof contextSchema>;
export type ChatCheckpoint = ChatThread['checkpoint'];
export type CheckpointInput = z.infer<typeof checkpointInput>;
type OldThread = z.infer<typeof oldDatabaseSchema>['threads'][number];

export const hasChat = (thread: Pick<ChatThread, 'request'>): boolean => thread.request.messageId !== null;

// People only talk here: nobody asked for work, and nobody worked. It starts when someone writes to a whole goal
// (chat-post.ts). A chat that asks for work always has acceptance criteria.
export const isTalk = (thread: Pick<ChatThread, 'request' | 'statusAt'>): boolean => hasChat(thread) && !thread.request.acceptanceCriteria.length && !thread.statusAt;
export const TALK = {
  summary: 'People talk about this goal here. Nobody asked for work.',
  nextStep: 'Read the messages, and answer those that name you or answer your posts. Start work only when your own user asks for it.',
};

export const isTerminal = (status: ChatStatus): boolean => status === 'done' || status === 'cancelled';

// What must fit together. Checked before every save, and for the files of Goaal 1.4 or older.
export function validateThreads(threads: (ChatThread | OldThread)[]): void {
  const ids = new Set<string>();
  const tasks = new Set<string>();
  function unique(id: string) {
    if (ids.has(id)) throw new Error(`Duplicate chat ID: ${id}`);
    ids.add(id);
  }
  for (const thread of threads) {
    unique(thread.id);
    if (tasks.has(thread.taskId)) throw new Error(`Duplicate task chat: ${thread.taskId}`);
    tasks.add(thread.taskId);
    if ((thread.status === 'in_progress') !== Boolean(thread.lease)) throw new Error('Chat owner does not match status.');
    if (thread.lease && Date.parse(thread.lease.expiresAt) <= Date.parse(thread.lease.heartbeatAt)) throw new Error('Invalid chat lease dates.');
    if (isTerminal(thread.status) !== (thread.checkpoint.nextStep === null)) throw new Error('Chat next step does not match status.');
    if (thread.status === 'blocked' && !thread.checkpoint.blockers.length) throw new Error('Blocked chat has no blocker.');
    if (thread.status === 'ready' && thread.checkpoint.blockers.length) throw new Error('Ready chat still has blockers.');
    const messages = new Map<string, ChatMessage>();
    const requests = new Set<string>();
    for (const [index, message] of thread.messages.entries()) {
      unique(message.id);
      if (message.sequence !== index + 1) throw new Error('Invalid chat message sequence.');
      if (message.replyTo && !messages.has(message.replyTo)) throw new Error('Chat reply points to a missing or later message.');
      const key = JSON.stringify([message.author.kind, message.author.id, message.clientRequestId]);
      if (requests.has(key)) throw new Error('Duplicate chat request ID.');
      requests.add(key);
      messages.set(message.id, message);
    }
    if (thread.request.messageId === null) {
      if (thread.messages.length) throw new Error('Work without a chat cannot have messages.');
    } else {
      const request = messages.get(thread.request.messageId);
      if (request?.author.kind !== 'user' || request.type !== 'request') throw new Error('Chat needs an original user request.');
    }
    if (thread.checkpoint.throughMessageId !== null && !messages.has(thread.checkpoint.throughMessageId)) throw new Error('Chat checkpoint references a missing message.');
  }
}

export function parseOldDatabase(text: string): OldThread[] {
  const { threads } = oldDatabaseSchema.parse(JSON.parse(text));
  validateThreads(threads);
  return threads;
}
