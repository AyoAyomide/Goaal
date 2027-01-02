// What a person writes in the chat of a goal, in the web app. A new message goes to the whole goal: to the chat of its top
// node, which starts with the first message. A comment goes under a post, in the chat where that post is.
//
// Whoever writes is 'user' here: in a workspace, person-view.ts makes that the person who signed in.
import { randomUUID } from 'node:crypto';
import RefusedError from '../errors/refusedError.ts';
import type { MessageLimits } from '../config.ts';
import type { Tab } from '../shared/types.ts';
import type { ChatRepository } from './chat-repository.ts';
import { TALK } from './chat-schema.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { append } from './task-work.ts';

// `id`: made by the page, the same each time it sends this message, so that it is saved once.
export interface NewPost { id: string; body: string; replyTo: string | null }

const MINUTE = 60_000;
const USER: ChatMessage['author'] = { kind: 'user', id: 'user' };
export const isOwn = (author: ChatMessage['author']): boolean => author.kind === USER.kind && author.id === USER.id;

function startTalk(goal: Tab, threads: ChatThread[], messages: ChatMessage[], body: string, directory: string | undefined, now: string): ChatThread {
  const title = goal.tree.title.trim().slice(0, 20_000) || 'Untitled';
  // No acceptance criteria: nobody asked for work. See isTalk.
  const request = { messageId: '', objective: body, acceptanceCriteria: [], constraints: [] };
  const work = threads.find(thread => thread.taskId === goal.tree.id);
  // Work that started without a chat goes on as it is.
  if (work) return Object.assign(work, { messages, request, revision: work.revision + 1 });
  const thread: ChatThread = {
    id: `chat_${randomUUID()}`, goalId: goal.id, taskId: goal.tree.id, title, status: 'ready', revision: 1, createdAt: now, updatedAt: now, agents: [], lease: null, messages, request,
    context: { projectRoot: null, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [], dataDirectory: directory },
    checkpoint: { throughMessageId: null, ...TALK, completedSteps: [], blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [], updatedAt: now },
  };
  threads.push(thread);
  return thread;
}

export async function savePost(chats: ChatRepository, goal: Tab, { id, body, replyTo }: NewPost, limits: MessageLimits): Promise<{ messageId: string }> {
  if (body.length > limits.maxLength) throw new RefusedError(413, `A message can have ${limits.maxLength} characters at most.`);
  return chats.change(goal.id, async (threads, earlier) => {
    const own = threads.flatMap(thread => thread.messages.filter(({ author }) => isOwn(author)));
    const sent = own.find(message => message.clientRequestId === id);
    if (sent) {
      if (sent.body !== body || (replyTo !== null && sent.replyTo !== replyTo)) throw new RefusedError(409, 'Another message was sent with this ID.');
      return { messageId: sent.id };
    }
    const now = chats.now();
    if (own.filter(message => Date.parse(message.createdAt) > now - MINUTE).length >= limits.perMinute) throw new RefusedError(429, 'You sent many messages. Wait a minute, then try again.');
    const time = new Date(now).toISOString();
    if (replyTo !== null) {
      const thread = threads.find(({ messages }) => messages.some(message => message.id === replyTo));
      if (!thread) throw new RefusedError(404, 'The post you comment on is not in this goal anymore.');
      return { messageId: append(thread, { author: USER, type: 'answer', body, replyTo, clientRequestId: id }, time).id };
    }
    const talk = threads.find(thread => thread.taskId === goal.tree.id && thread.request.messageId !== null);
    const thread = talk ?? startTalk(goal, threads, earlier(goal.tree.id), body, chats.directory, time);
    const message = append(thread, { author: USER, type: 'request', body, clientRequestId: id }, time);
    if (!talk) thread.request.messageId = message.id;
    return { messageId: message.id };
  });
}
