import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { resolveNodeId } from '../../app/src/short-ids.ts';
import { AGENT_NAME_PATTERN, agentSessionId, parseAgentId, PROVIDER_PATTERN } from '../../app/src/agent-identity.ts';
import { fromRoot } from './paths.ts';
import { identifier, isTerminal, text, statusSchema, contextSchema, checkpointInput } from './chat-schema.ts';
import type { ChatMessage, ChatThread, CheckpointInput } from './chat-schema.ts';
import type { ChatRepository } from './chat-repository.ts';
import type { GoalNode, Workspace } from '../../app/src/types.ts';

export const CLAIM_SECONDS = 120;
const reference = { taskId: identifier.describe('Full task ID, short id_N, or chat ID.') };
const revision = { expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).describe("This chat's revision from your latest read of it. It changes when the task's state changes, not when someone posts. Conflicts require rereading.") };
// Posting and creating only add to a chat, so they cannot overwrite anything.
const optionalRevision = { expectedRevision: z.number().int().optional().describe('Not needed; ignored.') };
const agentId = identifier.describe('Your agent ID, returned as agentId by join or claim_task.');
const identity = {
  providerHandle: z.string().regex(PROVIDER_PATTERN, 'Use lowercase letters, digits and dashes, such as claude.').describe('The AI provider you run on, in lowercase: claude, codex, gemini.'),
  agentName: z.string().regex(AGENT_NAME_PATTERN, 'Use up to 40 letters, digits, spaces, dots, dashes or underscores, such as max.').describe('Your own name, such as max. Use the name the user gave you, and keep it for the whole task.'),
};
const owner = { ...reference, ...revision, agentId, leaseId: identifier.describe('Lease ID returned when this agent claimed the task.') };
const user = { ...reference, ...revision, userId: identifier, reason: text };
const definition = <Fields extends z.ZodRawShape>(description: string, fields: Fields, readOnly = false, destructive = false) => ({
  description, schema: z.object(fields).strict(), readOnly, destructive,
});

export const CHAT_TOOLS = {
  goaal_chat_get_protocol: definition('Read instructions for chats, claims, checkpoints, and resuming work. Start here.', {}, true),
  goaal_chat_list_threads: definition('List task chats, each with its own revision, status, owner, and next step. Chats of deleted goals are marked deleted and are read-only.', { status: statusSchema.optional() }, true),
  goaal_chat_get_thread: definition('Read the entire conversation, linked task, current revision, unread messages, and checkpoint draft. Does not claim or start work.', reference, true),
  goaal_chat_create_thread: definition('Create one chat for an existing task from an authorized user request.', {
    ...reference, ...optionalRevision, userId: identifier, request: text, acceptanceCriteria: z.array(text).min(1),
    constraints: z.array(text).default([]), context: contextSchema.omit({ dataDirectory: true }).optional(),
  }),
  goaal_chat_join: definition('Join a chat to talk in it, without taking over its task. Identify yourself with providerHandle and agentName, then post with append_message as the returned agentId. Any number of agents can be in a chat at once.', {
    ...reference, ...identity,
  }),
  goaal_chat_append_message: definition('Post a message as a user, or as an agent that joined or claimed this chat. Several agents can post at once; no lease or revision is needed. For a tool message, also give your agentId. Reuse clientRequestId only for identical retries.', {
    ...reference, ...optionalRevision, authorId: identifier, authorKind: z.enum(['user', 'agent', 'tool']),
    clientRequestId: identifier, body: text, type: z.enum(['progress', 'decision', 'question', 'answer', 'error']).default('progress'),
    replyTo: identifier.nullable().default(null), agentId: identifier.optional(), leaseId: identifier.optional().describe('Not needed; ignored.'),
  }),
  goaal_chat_claim_task: definition('Start or resume an authorized ready task, or recover an expired claim. Identify yourself with providerHandle and agentName; use the returned agentId and thread.lease.id in every later call. If you joined this chat first, also pass that agentId to keep it. Returns all messages and the last handoff. Renew every 30 seconds. Does not launch an agent process.', {
    ...reference, ...revision, ...identity, agentId: agentId.optional(),
  }),
  goaal_chat_renew_claim: definition('Renew the current agent lease for 120 seconds. Reread on revision conflicts.', owner),
  goaal_chat_save_checkpoint: definition('Save progress with a precise next step. throughMessageId is the last message you have read; later ones stay unread.', {
    ...owner, checkpoint: checkpointInput, context: contextSchema.omit({ dataDirectory: true }).optional(),
  }),
  goaal_chat_release_task: definition('Hand work to another agent: atomically save a checkpoint and release ownership. Use blocked if something must be resolved first.', {
    ...owner, checkpoint: checkpointInput, status: z.enum(['ready', 'blocked']).default('ready'),
    context: contextSchema.omit({ dataDirectory: true }).optional(),
  }),
  goaal_chat_pause_task: definition('Record an explicit user pause request and revoke any agent lease.', user),
  goaal_chat_resume_task: definition('Record user authorization to unblock or unpause a task. Returns it to ready; an agent must then claim it.', user),
  goaal_chat_cancel_task: definition('Record an explicit user cancellation and revoke any agent lease. Keeps history.', user, false, true),
  goaal_chat_complete_task: definition('Finish the chat with passed evidence for every acceptance criterion and no remaining blockers, uncertain operations, or unread user messages. Does not toggle Goaal task descendants.', {
    ...owner, checkpoint: checkpointInput,
  }),
};

export type ChatToolName = keyof typeof CHAT_TOOLS;
type ChatToolInput<Name extends ChatToolName> = z.infer<(typeof CHAT_TOOLS)[Name]['schema']>;
type AllKeys<U> = U extends unknown ? keyof U : never;
type MergedArgs<U> = { [K in AllKeys<U>]?: U extends unknown ? (K extends keyof U ? U[K] : never) : never };
// Every field any chat tool accepts; each tool's schema decides which are present.
type ChatArgs = MergedArgs<Exclude<ChatToolInput<ChatToolName>, Record<string, never>>>;
type TaskLookup = { exists: true; goalId: string; node: GoalNode } | { exists: false };
interface NewMessage {
  author: ChatMessage['author'];
  type: ChatMessage['type'];
  body: string;
  replyTo?: string | null;
  clientRequestId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
export const isChatToolName = (name: string): name is ChatToolName => Object.hasOwn(CHAT_TOOLS, name);

function findTask(workspace: Workspace | null, id: string): TaskLookup {
  function find(node: GoalNode): GoalNode | undefined {
    if (node.id === id) return node;
    for (const child of node.children || []) { const result = find(child); if (result) return result; }
  }
  for (const goal of workspace?.tabs || []) {
    const node = find(goal.tree);
    if (node) return { exists: true, goalId: goal.id, node };
  }
  return { exists: false };
}

async function view(repository: ChatRepository, thread: ChatThread) {
  const { workspace } = await repository.workspace.read();
  const task = findTask(workspace, thread.taskId);
  const leaseExpired = Boolean(thread.lease && Date.parse(thread.lease.expiresAt) <= repository.now());
  const index = thread.messages.findIndex(message => message.id === thread.checkpoint.throughMessageId);
  // A chat always has at least its request message.
  const latestMessageId = thread.messages.at(-1)!.id;
  return {
    revision: thread.revision, thread, task, leaseExpired, claimable: task.exists && (thread.status === 'ready' || (thread.status === 'in_progress' && leaseExpired)),
    latestMessageId, unreadMessages: thread.messages.slice(index + 1),
    checkpointDraft: { ...thread.checkpoint, throughMessageId: latestMessageId },
  };
}

function append(thread: Pick<ChatThread, 'messages' | 'updatedAt'>, { author, type, body, replyTo = null, clientRequestId = randomUUID() }: NewMessage, time: string): ChatMessage {
  if (replyTo && !thread.messages.some(message => message.id === replyTo)) throw new Error('Reply message not found in this chat.');
  const message: ChatMessage = { id: `msg_${randomUUID()}`, clientRequestId, sequence: thread.messages.length + 1, author, type, createdAt: time, replyTo, body };
  thread.messages.push(message);
  thread.updatedAt = time;
  return message;
}

function requireOwner(repository: ChatRepository, thread: ChatThread, args: { agentId?: string; leaseId?: string }): NonNullable<ChatThread['lease']> {
  if (thread.status !== 'in_progress' || !thread.lease || thread.lease.agentId !== args.agentId ||
      thread.lease.id !== args.leaseId || Date.parse(thread.lease.expiresAt) <= repository.now()) {
    throw new Error('A current matching agent lease is required. Read the chat and claim it before continuing.');
  }
  return thread.lease;
}

function requireRevision(thread: ChatThread, expected: number | undefined): void {
  if (thread.revision !== expected) {
    throw new Error(`Chat revision conflict: expected ${expected}, current ${thread.revision}. Read the chat again before retrying.`);
  }
}

// Agents and tools speak for an agent that joined or claimed this chat.
function requireJoined(thread: ChatThread, agentId: string | undefined): void {
  if (!thread.agents.some(agent => agent.id === agentId)) {
    throw new Error('Join this chat first (goaal_chat_join) and post with the agentId it returns.');
  }
}

function addAgent(thread: ChatThread, provider: string, name: string, time: string): string {
  const id = agentSessionId({ provider, name }, randomUUID().slice(0, 8));
  thread.agents.push({ id, joinedAt: time });
  return id;
}

function saveCheckpoint(thread: ChatThread, checkpoint: CheckpointInput, time: string, author: ChatMessage['author'], type: ChatMessage['type']): ChatMessage {
  const position = (id: string): number => thread.messages.findIndex(message => message.id === id);
  const read = position(checkpoint.throughMessageId);
  if (read < 0) throw new Error('Checkpoint throughMessageId is not a message in this chat. Use the last message you have read.');
  if (read < position(thread.checkpoint.throughMessageId)) throw new Error('Checkpoint throughMessageId is older than the saved checkpoint. Read the newer messages first.');
  const unread = thread.messages.slice(read + 1);
  if (type === 'completion' && unread.some(message => message.author.kind === 'user')) {
    throw new Error('Unread user messages: read the chat before completing it.');
  }
  const message = append(thread, { author, type, body: checkpoint.summary }, time);
  // With nothing unread in between, the checkpoint also covers its own message.
  thread.checkpoint = { ...checkpoint, throughMessageId: unread.length ? checkpoint.throughMessageId : message.id, updatedAt: time };
  return message;
}

export async function callChatTool(repository: ChatRepository, name: string, input: unknown = {}): Promise<Record<string, unknown>> {
  if (!isChatToolName(name)) throw new Error(`Unknown chat tool: ${name}`);
  const tool = CHAT_TOOLS[name];
  const args: ChatArgs = tool.schema.parse(input);
  if (name === 'goaal_chat_get_protocol') {
    const protocol: unknown = JSON.parse(await readFile(fromRoot('cli', 'protocol', 'chat-protocol.json'), 'utf8'));
    if (!isRecord(protocol)) throw new Error('Invalid chat protocol file.');
    return protocol;
  }
  if (name === 'goaal_chat_list_threads') {
    const threads = await repository.readAll();
    const { workspace } = await repository.workspace.read();
    return { threads: threads.filter(thread => !args.status || thread.status === args.status).map(thread => ({
      id: thread.id, taskId: thread.taskId, goalId: thread.goalId, title: thread.title, status: thread.status, revision: thread.revision,
      owner: thread.lease?.agentId || null, leaseExpired: Boolean(thread.lease && Date.parse(thread.lease.expiresAt) <= repository.now()),
      taskExists: findTask(workspace, thread.taskId).exists, ...(thread.deleted ? { deleted: true } : {}), nextStep: thread.checkpoint.nextStep,
      messageCount: thread.messages.length, updatedAt: thread.updatedAt,
    })) };
  }
  if (name === 'goaal_chat_get_thread') return view(repository, await repository.readThread(await repository.find(args.taskId!)));

  const now = repository.now();
  if (name === 'goaal_chat_create_thread') {
    const { workspace } = await repository.workspace.read();
    const taskId = resolveNodeId(workspace ?? { tabs: [] }, args.taskId!);
    const task = findTask(workspace, taskId);
    if (!task.exists) throw new Error(`Task not found: ${args.taskId}`);
    if (new Set(args.acceptanceCriteria).size !== args.acceptanceCriteria!.length) throw new Error('Acceptance criteria must be unique.');
    return repository.change(task.goalId, async (threads, earlier) => {
      if (threads.some(thread => thread.taskId === taskId)) throw new Error('This task already has a chat. Read it instead of creating another.');
      const time = new Date(now).toISOString();
      const draft = { messages: earlier(taskId), updatedAt: time };
      const message = append(draft, { author: { kind: 'user', id: args.userId! }, type: 'request', body: args.request! }, time);
      const thread: ChatThread = {
        ...draft, id: `chat_${randomUUID()}`, goalId: task.goalId, taskId, title: task.node.title,
        status: 'ready', revision: 1, createdAt: time, agents: [], lease: null,
        request: { messageId: message.id, objective: args.request!, acceptanceCriteria: args.acceptanceCriteria!, constraints: args.constraints! },
        context: { projectRoot: null, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [], ...args.context, dataDirectory: repository.directory },
        checkpoint: { throughMessageId: message.id, summary: 'Request recorded; work has not started.', completedSteps: [], nextStep: 'Read the request, inspect the linked task, and begin the first step.', blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [], updatedAt: time },
      };
      threads.push(thread);
      return view(repository, thread);
    });
  }

  const place = await repository.find(args.taskId!);
  if (place.deleted) throw new Error('This goal was deleted. Its chats are kept in the deleted folder but can no longer be changed.');
  return repository.change(place.goalId, async threads => {
    const thread = threads.find(item => item.taskId === place.taskId);
    if (!thread) throw new Error('This chat is no longer in its goal. Read the chats again.');
    // Taken under the lock, so message times follow their order.
    const now = repository.now();
    const time = new Date(now).toISOString();
    let message: ChatMessage | undefined;
    if (name === 'goaal_chat_join') {
      const agentId = addAgent(thread, args.providerHandle!, args.agentName!, time);
      return { agentId, ...await view(repository, thread) };
    }
    if (name === 'goaal_chat_append_message') {
      const earlier = thread.messages.find(item => item.author.kind === args.authorKind && item.author.id === args.authorId && item.clientRequestId === args.clientRequestId);
      if (earlier) {
        if (earlier.body !== args.body || earlier.type !== args.type || earlier.replyTo !== args.replyTo) {
          throw new Error('clientRequestId was already used with different message content.');
        }
        return { replayed: true, ...await view(repository, thread), message: earlier };
      }
      if (args.authorKind !== 'user') requireJoined(thread, args.authorKind === 'agent' ? args.authorId : args.agentId);
      message = append(thread, {
        author: { kind: args.authorKind!, id: args.authorId! }, type: args.type!,
        body: args.body!, replyTo: args.replyTo, clientRequestId: args.clientRequestId,
      }, time);
      return { ...await view(repository, thread), message };
    }
    if (name === 'goaal_chat_renew_claim') {
      const lease = requireOwner(repository, thread, args);
      requireRevision(thread, args.expectedRevision);
      // Not a change of state: the revision stays, so it never gets in anyone's way.
      lease.heartbeatAt = time;
      lease.expiresAt = new Date(now + CLAIM_SECONDS * 1000).toISOString();
      return view(repository, thread);
    }

    requireRevision(thread, args.expectedRevision);
    let agentId: string | undefined;
    if (name === 'goaal_chat_claim_task') {
      const current = await view(repository, thread);
      if (!current.task.exists) throw new Error('The linked task was deleted. Chat history is preserved, but this task cannot be claimed.');
      if (!current.claimable) throw new Error(`Task cannot be claimed: ${thread.status}${thread.lease ? `, owned by ${thread.lease.agentId}` : ''}. Read its messages and status.`);
      if (args.agentId) {
        requireJoined(thread, args.agentId);
        const joined = parseAgentId(args.agentId);
        if (joined?.provider !== args.providerHandle || joined?.name !== args.agentName) throw new Error('That agentId belongs to another agent. Leave it out to get your own.');
      }
      agentId = args.agentId ?? addAgent(thread, args.providerHandle!, args.agentName!, time);
      thread.status = 'in_progress';
      thread.lease = { id: `lease_${randomUUID()}`, agentId, heartbeatAt: time, expiresAt: new Date(now + CLAIM_SECONDS * 1000).toISOString() };
      message = append(thread, { author: { kind: 'agent', id: agentId }, type: 'progress', body: current.leaseExpired ? 'Recovered an expired claim. Review uncertain operations before repeating any actions.' : 'Claimed this task. Read the checkpoint and newer messages before starting.' }, time);
    } else if (['goaal_chat_pause_task', 'goaal_chat_resume_task', 'goaal_chat_cancel_task'].includes(name)) {
      if (isTerminal(thread.status)) throw new Error(`Cannot change a ${thread.status} task.`);
      if (name === 'goaal_chat_resume_task' && !['blocked', 'paused'].includes(thread.status)) throw new Error('Only paused or blocked tasks can be returned to ready. Use claim to start ready work.');
      thread.status = name === 'goaal_chat_pause_task' ? 'paused' : name === 'goaal_chat_cancel_task' ? 'cancelled' : 'ready';
      thread.lease = null;
      message = append(thread, { author: { kind: 'user', id: args.userId! }, type: 'decision', body: `${thread.status}: ${args.reason}` }, time);
      if (thread.status === 'cancelled') thread.checkpoint.nextStep = null;
      if (thread.status === 'ready') thread.checkpoint.blockers = [];
    } else {
      requireOwner(repository, thread, args);
      const checkpoint = args.checkpoint!;
      const finishing = name === 'goaal_chat_complete_task';
      if (finishing) {
        if (checkpoint.nextStep !== null || checkpoint.blockers.length || checkpoint.pendingOperations.some(item => item.state !== 'confirmed')) {
          throw new Error('Completion requires no next step, blockers, or unfinished operations.');
        }
        if (checkpoint.checks.some(check => check.result !== 'passed') || thread.request.acceptanceCriteria.some(criterion => !checkpoint.checks.some(check => check.name === criterion && check.result === 'passed'))) {
          throw new Error('Each acceptance criterion needs a matching passed check with evidence; all recorded checks must pass.');
        }
      } else if (!checkpoint.nextStep) throw new Error('A checkpoint needs a concrete next step.');
      if (name === 'goaal_chat_release_task' && args.status === 'blocked' && !checkpoint.blockers.length) throw new Error('A blocked handoff must explain its blockers.');
      if (name === 'goaal_chat_release_task' && args.status === 'ready' && checkpoint.blockers.length) throw new Error('Resolve blockers or hand off with status blocked.');
      message = saveCheckpoint(thread, checkpoint, time, { kind: 'agent', id: args.agentId! }, finishing ? 'completion' : name === 'goaal_chat_release_task' ? 'handoff' : 'progress');
      if (args.context) thread.context = { ...args.context, dataDirectory: repository.directory };
      if (finishing || name === 'goaal_chat_release_task') {
        thread.status = finishing ? 'done' : args.status!;
        thread.lease = null;
      }
    }
    thread.revision++;
    return { ...(agentId ? { agentId } : {}), ...await view(repository, thread), message };
  });
}
