import { z } from 'zod';

export const text = z.string().trim().min(1).max(20000);
export const identifier = z.string().trim().min(1).max(256);
export const timestamp = z.iso.datetime({ offset: true });
export const statusSchema = z.enum(['ready', 'in_progress', 'blocked', 'paused', 'done', 'cancelled']);
const strings = z.array(text);
const artifact = z.object({ path: text, description: text }).strict();
export const contextSchema = z.object({
  projectRoot: text.nullable(), dataDirectory: text, branch: text.nullable(),
  baseCommit: text.nullable(), workingTreeSummary: text.nullable(), relatedFiles: z.array(artifact),
}).strict();
export const checkpointFields = {
  throughMessageId: identifier, summary: text, completedSteps: strings, nextStep: text.nullable(),
  blockers: strings, decisions: strings,
  checks: z.array(z.object({ name: text, command: text.nullable(), result: z.enum(['passed', 'failed', 'not_run']), evidence: text }).strict()),
  artifacts: z.array(artifact),
  pendingOperations: z.array(z.object({ id: identifier, action: text, state: z.enum(['planned', 'started', 'confirmed', 'unknown']), evidence: text.nullable() }).strict()),
};
export const checkpointInput = z.object({ ...checkpointFields, updatedAt: timestamp.optional() }).strict();
export const messageSchema = z.object({
  id: identifier, clientRequestId: identifier, sequence: z.number().int().positive(),
  author: z.object({ kind: z.enum(['user', 'agent', 'tool']), id: identifier }).strict(),
  type: z.enum(['request', 'progress', 'decision', 'question', 'answer', 'handoff', 'completion', 'error']),
  createdAt: timestamp, replyTo: identifier.nullable(), body: text,
}).strict();
export const databaseSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().nonnegative(),
  threads: z.array(z.object({
    id: identifier, goalId: identifier, taskId: identifier, title: text, status: statusSchema,
    createdAt: timestamp, updatedAt: timestamp,
    request: z.object({ messageId: identifier, objective: text, acceptanceCriteria: strings.min(1), constraints: strings }).strict(),
    context: contextSchema,
    lease: z.object({ id: identifier, agentId: identifier, heartbeatAt: timestamp, expiresAt: timestamp }).strict().nullable(),
    checkpoint: z.object({ ...checkpointFields, updatedAt: timestamp }).strict(),
    messages: z.array(messageSchema).min(1),
  }).strict()),
}).strict();

export type ChatDatabase = z.infer<typeof databaseSchema>;
export type ChatThread = ChatDatabase['threads'][number];
export type ChatMessage = z.infer<typeof messageSchema>;
export type ChatStatus = z.infer<typeof statusSchema>;
export type ChatContext = z.infer<typeof contextSchema>;
export type ChatCheckpoint = ChatThread['checkpoint'];
export type CheckpointInput = z.infer<typeof checkpointInput>;

// Cross-field checks also protect against a valid-looking but inconsistent edited file.
export function validateChatDatabase(value: unknown): ChatDatabase {
  const data = databaseSchema.parse(value);
  if (!Number.isSafeInteger(data.revision)) throw new Error('Invalid chat revision.');
  const ids = new Set<string>();
  const tasks = new Set<string>();
  function unique(id: string) {
    if (ids.has(id)) throw new Error(`Duplicate chat ID: ${id}`);
    ids.add(id);
  }
  for (const thread of data.threads) {
    unique(thread.id);
    if (tasks.has(thread.taskId)) throw new Error(`Duplicate task chat: ${thread.taskId}`);
    tasks.add(thread.taskId);
    if ((thread.status === 'in_progress') !== Boolean(thread.lease)) throw new Error('Chat owner does not match status.');
    if (thread.lease && Date.parse(thread.lease.expiresAt) <= Date.parse(thread.lease.heartbeatAt)) throw new Error('Invalid chat lease dates.');
    const terminal = ['done', 'cancelled'].includes(thread.status);
    if (terminal !== (thread.checkpoint.nextStep === null)) throw new Error('Chat next step does not match status.');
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
    const request = messages.get(thread.request.messageId);
    if (request?.author.kind !== 'user' || request.type !== 'request') throw new Error('Chat needs an original user request.');
    if (!messages.has(thread.checkpoint.throughMessageId)) throw new Error('Chat checkpoint references a missing message.');
  }
  return data;
}
