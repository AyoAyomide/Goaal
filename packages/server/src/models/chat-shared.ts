// Task chats in shared goals: what is sent, and how chats from other members are added here.
//
// Shared: a chat's title, request, status and messages, with the poster's name.
// Kept here: project context (paths, branch), checkpoints, claims, joined agents, skills and on-call list.
//
// Messages are matched by ID and only ever added. They go at the end of the chat in the order they
// arrive, so a late message is still unread; the app sorts posts by time.
// A chat that another member started is stored as paused, so no agent here can claim it until
// the user resumes it.
//
// SharedChats holds members' names and the last status change by another member. It is saved with the
// chats of the goal. One that can't be read counts as empty and is rebuilt from the relay before
// anything is sent (see needsRebuild).
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isPersonId, memberAuthorId, parseAgentId, parseMemberAuthor } from '../shared/agent-identity.ts';
import { cleanName } from '../shared/member-profile.ts';
import { isSafeId } from '../shared/short-ids.ts';
import { hasChat, identifier, isTalk, isTerminal, TALK, messageSchema, statusSchema, text, timestamp } from './chat-schema.ts';
import type { ChatMessage, ChatStatus, ChatThread } from './chat-schema.ts';

// The most chat text sent with one goal. Older messages stay on the computers that have them.
export const MAX_CHAT_BYTES = 4 * 1024 * 1024;

export const CLAIMED = 'Claimed this task. Read the checkpoint and newer messages before starting.';
export const RECOVERED = 'Recovered an expired claim. Review uncertain operations before repeating any actions.';

const memberId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const memberSchema = z.object({
  id: memberId, name: z.string().transform(cleanName).nullable(),
  kind: z.enum(['person', 'agent']).optional(), providerHandle: z.string().max(32).optional(),
});
const sharedStatus = z.object({ value: statusSchema, at: timestamp, member: memberId });
export const sharedFileSchema = z.object({
  format: z.literal('goaal-shared-chats'), version: z.literal(1), goalId: identifier,
  revision: z.number().int().nonnegative(),
  members: z.array(memberSchema),
  tasks: z.array(z.object({ taskId: identifier, status: sharedStatus, trimmed: z.boolean() })),
  // True while what was damaged has not come back from the relay.
  rebuild: z.boolean().optional(),
});
// `asks`: tasks where another person of the workspace said last what to do, and that the person who looks has not agreed to. Never saved:
// see person-view.ts.
export type SharedChats = z.infer<typeof sharedFileSchema> & { asks?: string[] };
export type ChatMember = z.infer<typeof memberSchema>;

// What travels inside the encrypted goal, as `chats`.
export const wireMessageSchema = z.object({
  id: identifier, member: memberId, kind: z.enum(['user', 'agent', 'tool']),
  agent: z.string().max(120).refine(id => parseAgentId(id) !== null).optional(),
  type: messageSchema.shape.type, createdAt: timestamp, replyTo: identifier.nullable(), body: text,
});
export const wireChatSchema = z.object({
  taskId: identifier.refine(isSafeId), title: text, createdAt: timestamp,
  request: z.object({ messageId: identifier, acceptanceCriteria: z.array(text), constraints: z.array(text) }),
  status: sharedStatus, trimmed: z.boolean().optional(),
});
export type WireMessage = z.infer<typeof wireMessageSchema>;
export type WireChat = z.infer<typeof wireChatSchema> & { messages: WireMessage[] };
export interface WireChats { shared: boolean; members: ChatMember[]; list: WireChat[] }

const time = (iso: string): number => Date.parse(iso);
const oldestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }): number =>
  time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const emptyShared = (goalId: string): SharedChats => ({ format: 'goaal-shared-chats', version: 1, goalId, revision: 0, members: [], tasks: [] });

// Null: nothing from other members yet.
export function parseShared(saved: string | null, goalId: string): SharedChats {
  if (saved === null) return emptyShared(goalId);
  try { return sharedFileSchema.parse(JSON.parse(saved)); }
  catch { return { ...emptyShared(goalId), rebuild: true }; }
}

// Whether members' names and statuses were lost here: they are damaged, or gone although members
// have posted. Until they are read again, this computer's own older status must not be sent.
export const needsRebuild = (shared: SharedChats, threads: Pick<ChatThread, 'messages'>[]): boolean => shared.rebuild
  ?? (shared.revision === 0 && threads.some(thread => thread.messages.some(message => parseMemberAuthor(message.author.id))));

// Reads `chats` from another member. Parts that are not valid are left out. Null: the sender's
// Goaal does not know about chats.
export function parseWire(value: unknown): WireChats | null {
  const outer = z.object({ shared: z.boolean(), members: z.array(z.unknown()).catch([]), list: z.array(z.unknown()).catch([]) }).safeParse(value);
  if (!outer.success) return null;
  const valid = <T>(schema: z.ZodType<T>, items: unknown[]): T[] => items.flatMap(item => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const list = outer.data.shared ? outer.data.list.flatMap((item): WireChat[] => {
    const chat = wireChatSchema.safeParse(item);
    const messages = (item as { messages?: unknown } | null)?.messages;
    return chat.success && Array.isArray(messages) ? [{ ...chat.data, messages: valid(wireMessageSchema, messages) }] : [];
  }) : [];
  return { shared: outer.data.shared, members: valid(memberSchema, outer.data.members), list };
}

const isClaimNote = (message: ChatMessage): boolean => message.author.kind === 'agent' && (message.body === CLAIMED || message.body === RECOVERED);

// Marks the message that a pause, resume or cancel posts.
const STATUS_CHANGE = 'status-change/';
export const statusChangeId = (): string => STATUS_CHANGE + randomUUID();

// Goaal 1.4 saved no time for a change of status, but posted a message with every one. Undefined: no
// change here yet.
export const oldStatusAt = (messages: ChatMessage[]): string | undefined => messages.findLast(message => !parseMemberAuthor(message.author.id) && (
  message.type === 'handoff' || message.type === 'completion' || isClaimNote(message)
  || (message.author.kind === 'user' && message.type === 'decision' && message.clientRequestId.startsWith(STATUS_CHANGE))))?.createdAt;

// When the status last changed on this computer; 0 when it never did.
const localStatusTime = (thread: ChatThread): number =>
  thread.statusAt ? time(thread.statusAt) : startedByMember(thread) ? 0 : time(thread.createdAt);

export function startedByMember(thread: Pick<ChatThread, 'messages' | 'request'>): string | null {
  const request = hasChat(thread) ? thread.messages.find(message => message.id === thread.request.messageId) : undefined;
  return request ? parseMemberAuthor(request.author.id)?.memberId ?? null : null;
}

export interface StatusView {
  // The latest status, whoever set it.
  status: ChatStatus;
  // The member who set it; null when it was set here.
  by: string | null;
  // A member says there is work to do, but the user here has not said yes.
  needsUserOk: boolean;
  // Nothing another member did stops an agent here from starting.
  open: boolean;
}

// Whether people only talk here, also on the computers of other members.
export function isOnlyTalk(thread: ChatThread, shared: SharedChats): boolean {
  const theirs = shared.tasks.find(task => task.taskId === thread.taskId)?.status;
  return isTalk(thread) && !(theirs && time(theirs.at) > time(thread.createdAt));
}

export function statusView(thread: ChatThread, shared: SharedChats): StatusView {
  if (isOnlyTalk(thread, shared)) return { status: 'ready', by: null, needsUserOk: false, open: true };
  const theirs = shared.tasks.find(task => task.taskId === thread.taskId)?.status;
  const wins = theirs && time(theirs.at) >= localStatusTime(thread);
  const status = wins ? theirs.value : thread.status;
  return {
    status, by: wins ? theirs.member : null, open: !wins || status === 'ready',
    needsUserOk: !isTerminal(status) && ((thread.status === 'paused' && (Boolean(wins) || localStatusTime(thread) === 0)) || Boolean(shared.asks?.includes(thread.taskId))),
  };
}

export const memberOf = (shared: SharedChats, id: string): ChatMember => shared.members.find(member => member.id === id) ?? { id, name: null };

// The chats of one goal as they are sent. `since`: leave out this computer's messages from before
// then, except the request of a chat that has newer ones.
// `sentId`: the ID by which the others know someone.
export function toWire(threads: ChatThread[], shared: SharedChats, me: ChatMember, since: string | null, sentId = (id: string): string => id): WireChats {
  const used = new Set<string>();
  const list = threads.flatMap((thread): WireChat[] => {
    const known = shared.tasks.find(task => task.taskId === thread.taskId);
    const recent = (message: ChatMessage): boolean => !since || time(message.createdAt) >= time(since);
    const kept = thread.messages.filter(message => !isClaimNote(message) && (parseMemberAuthor(message.author.id) || recent(message)));
    if (!kept.length) return [];
    const request = thread.messages.find(message => message.id === thread.request.messageId)!;
    if (!kept.includes(request)) kept.push(request);
    const messages = kept.map((message): WireMessage => {
      const from = parseMemberAuthor(message.author.id);
      const agent = from ? from.agentId : message.author.id;
      const member = from ? sentId(from.memberId) : me.id;
      used.add(member);
      return {
        id: message.id, member, kind: message.author.kind,
        ...(message.author.kind === 'agent' && parseAgentId(agent) ? { agent } : {}),
        type: message.type, createdAt: message.createdAt, replyTo: message.replyTo, body: message.body,
      };
    }).sort(oldestFirst);
    const view = statusView(thread, shared);
    return [{
      taskId: thread.taskId, title: thread.title, createdAt: thread.createdAt,
      request: { messageId: request.id, acceptanceCriteria: thread.request.acceptanceCriteria, constraints: thread.request.constraints },
      status: view.by ? known!.status : { value: view.status, at: new Date(localStatusTime(thread)).toISOString(), member: me.id },
      ...(known?.trimmed ? { trimmed: true } : {}), messages,
    }];
  });
  // A name is sent only once that member has said something.
  return { shared: true, members: [me, ...shared.members.filter(member => member.id !== me.id)].filter(member => used.has(member.id)), list };
}

// Keeps the newest messages that fit in `budget` bytes, across all chats of the goal.
export function fitChats(wire: WireChats, budget: number): { wire: WireChats; trimmed: boolean } {
  const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value)) + 1;
  const all = wire.list.flatMap(chat => chat.messages.map(message => ({ chat, message }))).sort((a, b) => oldestFirst(b.message, a.message));
  const kept = new Map<WireChat, Set<string>>();
  let left = budget - bytes(wire.members);
  let trimmed = false;
  for (const { chat, message } of all) {
    const ids = kept.get(chat);
    if (ids?.has(message.id)) continue;
    // The first message of a chat also brings the chat's title and request.
    const request = ids ? undefined : chat.messages.find(item => item.id === chat.request.messageId);
    const cost = bytes(message) + (ids ? 0 : bytes({ ...chat, messages: [] }) + (request && request !== message ? bytes(request) : 0));
    if (cost > left) { trimmed = true; break; }
    left -= cost;
    if (ids) ids.add(message.id);
    else kept.set(chat, new Set([message.id, ...(request ? [request.id] : [])]));
  }
  if (!trimmed) return { wire, trimmed };
  const list = wire.list.flatMap((chat): WireChat[] => {
    const ids = kept.get(chat);
    if (!ids) return [];
    return ids.size === chat.messages.length ? [chat] : [{ ...chat, trimmed: true, messages: chat.messages.filter(message => ids.has(message.id)) }];
  });
  return { wire: { ...wire, list }, trimmed };
}

// Whether `mine` has anything `theirs` lacks. Only what is missing counts, so two computers that
// keep a different number of old messages never send back and forth.
export function hasMore(mine: WireChats, theirs: WireChats | null, me: string): boolean {
  if (!theirs) return mine.list.length > 0;
  const ids = new Set(theirs.list.flatMap(chat => chat.messages.map(message => message.id)));
  const statuses = new Map(theirs.list.map(chat => [chat.taskId, chat.status]));
  if (mine.list.some(chat => chat.messages.some(message => !ids.has(message.id)))) return true;
  if (mine.list.some(({ taskId, status }) => {
    const other = statuses.get(taskId);
    return !other || (status.value !== other.value && time(status.at) > time(other.at));
  })) return true;
  const own = (wire: WireChats) => { const found = wire.members.find(member => member.id === me); return found && [found.name, found.kind, found.providerHandle]; };
  return Boolean(own(mine)) && JSON.stringify(own(mine)) !== JSON.stringify(own(theirs));
}

// A short fingerprint of what would be sent.
export function wireDigest(wire: WireChats | null, me: string): string {
  if (!wire) return 'none';
  return createHash('sha256').update(JSON.stringify([wire.shared, wire.members.filter(member => member.id === me),
    wire.list.map(chat => [chat.taskId, chat.status, chat.messages.map(message => message.id).sort()]).sort()])).digest('base64url');
}

export interface MergeOptions {
  goalId: string;
  dataDirectory?: string;
  me: string;
  now: number;
  // Tasks of other goals here: a member must not be able to add a chat to those.
  otherTasks: Set<string>;
  // Messages saved for a task that has no chat yet.
  earlier: (taskId: string) => ChatMessage[];
}

// Adds what other members said to the local chats. Nothing that is already here changes.
export function mergeWire(threads: ChatThread[], shared: SharedChats, wire: WireChats, { goalId, dataDirectory, me, now, otherTasks, earlier }: MergeOptions): void {
  for (const member of wire.members) {
    // Their names come from the workspace itself.
    if (member.id === me || isPersonId(member.id)) continue;
    const at = shared.members.findIndex(item => item.id === member.id);
    if (at < 0) shared.members.push(member);
    else shared.members[at] = member;
  }
  const seen = new Set(threads.flatMap(thread => [thread.id, ...thread.messages.map(message => message.id)]));
  for (const chat of wire.list) {
    if (otherTasks.has(chat.taskId)) continue;
    let thread = threads.find(item => item.taskId === chat.taskId);
    // Work started here before the member's chat came: that chat is added to it.
    const work = thread && !hasChat(thread) ? thread : undefined;
    if (work) thread = undefined;
    const messages = thread?.messages ?? earlier(chat.taskId);
    const presentIds = new Set<string>();
    for (const message of messages) {
      seen.add(message.id);
      presentIds.add(message.id);
    }
    const waiting = new Map(chat.messages.filter(message => !seen.has(message.id)).sort(oldestFirst).map(message => [message.id, message]));
    // Iterative traversal so deep replyTo chains cannot overflow the call stack.
    const add = (start: WireMessage): void => {
      const chain: WireMessage[] = [];
      let current: WireMessage | undefined = start;
      while (current && waiting.has(current.id)) {
        waiting.delete(current.id);
        chain.push(current);
        current = current.replyTo ? waiting.get(current.replyTo) : undefined;
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const message = chain[i]!;
        // Our own messages are always here already, so one that claims to be ours is not.
        // Nor can it be from someone of this workspace: they do not write through the relay.
        const author = memberAuthorId(message.member === me || isPersonId(message.member) ? 'unknown' : message.member, message.agent);
        seen.add(message.id);
        presentIds.add(message.id);
        messages.push({
          id: message.id, clientRequestId: message.id, sequence: messages.length + 1, author: { kind: message.kind, id: author }, type: message.type,
          createdAt: message.createdAt, replyTo: message.replyTo && presentIds.has(message.replyTo) ? message.replyTo : null, body: message.body,
        });
      }
    };
    if (!thread) {
      const incoming = waiting.get(chat.request.messageId);
      if (incoming) add(incoming);
      // Already here when an earlier save stopped after the messages were written.
      const request = messages.find(message => message.id === chat.request.messageId);
      if (request?.author.kind !== 'user' || request.type !== 'request') continue;
      const asked = { messageId: request.id, objective: request.body, acceptanceCriteria: chat.request.acceptanceCriteria, constraints: chat.request.constraints };
      if (work) thread = Object.assign(work, { messages, request: asked, revision: work.revision + 1 });
      else thread = {
        id: `chat_${randomUUID()}`, goalId, taskId: chat.taskId, title: chat.title, status: 'paused', revision: 1,
        createdAt: chat.createdAt, updatedAt: chat.createdAt, agents: [], lease: null, messages,
        request: asked,
        context: { projectRoot: null, dataDirectory, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [] },
        checkpoint: {
          throughMessageId: request.id, completedSteps: [], ...(asked.acceptanceCriteria.length ? {
            summary: 'Another member of this shared goal started this chat. No work was done on this computer.',
            nextStep: 'Ask the user here before starting. If they agree, resume the task, then claim it.',
          } : TALK), blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [],
          updatedAt: new Date(now).toISOString(),
        },
      };
      if (!work) threads.push(thread);
    }
    for (const message of [...waiting.values()]) if (waiting.has(message.id)) add(message);

    // Our own status comes back with everyone's messages; the local chat already has it.
    if (chat.status.member === me) continue;
    const task = shared.tasks.find(item => item.taskId === chat.taskId);
    // A clock that runs ahead must not win over every later change.
    const status = { ...chat.status, ...(isPersonId(chat.status.member) ? { member: 'unknown' } : {}), at: time(chat.status.at) > now ? new Date(now).toISOString() : chat.status.at };
    if (!task) shared.tasks.push({ taskId: chat.taskId, trimmed: chat.trimmed ?? false, status });
    else {
      if (time(status.at) > time(task.status.at)) task.status = status;
      if (chat.trimmed) task.trimmed = true;
    }
  }
}
