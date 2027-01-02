// What a person writes in the chat of a goal: a message to the whole goal, or a comment under a post.
//
//   draftOf(goalId, postId), saveDraft(...)   the text in the box. Each goal and each thread has its own, and it stays
//                                             when the chat closes or another goal opens
//   sendPost(goalId, postId, body)            shows the message at once, and saves it (POST /api/chats)
//   sendAgain(post)                           once more, with the same ID: the server never saves it twice
//   takeBack(post)                            a message that was not sent goes back into the box
//   mentionsFor(goalId, typed)                who "@typed" can be
//
// Messages that are on their way are in `outbox` (chat.ts), until the chat comes with them.
import { reactive } from 'vue';
import { parsePerson, personLabel, samePerson } from '../../../server/src/shared/task-people.ts';
import { hasFixedName } from '../../../server/src/shared/known-agents.ts';
import { t } from '../i18n/index.ts';
import { apiFetch } from '../local-api.ts';
import { askNow, outbox } from './chat.ts';
import type { OutgoingPost } from './chat.ts';
import { isConnectionProblem } from './connection-problem.ts';
import { me, peopleFor } from './people.ts';
import { personText } from './people-names.ts';
import { flushGoalChanges, whenGoalsHidden } from './store.ts';

const SEND_MS = 15_000;
const MENTIONS = 6;

const drafts = reactive<Record<string, string>>({});
const keyOf = (goalId: string, postId: string | null): string => `${goalId}/${postId ?? ''}`;
export const draftOf = (goalId: string, postId: string | null): string => drafts[keyOf(goalId, postId)] ?? '';
export function saveDraft(goalId: string, postId: string | null, text: string): void {
  if (text) drafts[keyOf(goalId, postId)] = text;
  else delete drafts[keyOf(goalId, postId)];
}
whenGoalsHidden(() => { for (const key of Object.keys(drafts)) delete drafts[key]; });

async function save(post: OutgoingPost): Promise<void> {
  try {
    // A new goal may not be on the server yet.
    await flushGoalChanges();
    const response = await apiFetch('/api/chats', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(SEND_MS),
      body: JSON.stringify({ goalId: post.goalId, post: { id: post.id, body: post.body, replyTo: post.replyTo } }),
    });
    const answer = await response.json().catch(() => ({})) as { messageId?: string; error?: string };
    if (!response.ok || !answer.messageId) throw new Error(answer.error ?? '');
    Object.assign(post, { state: 'saved', messageId: answer.messageId });
    askNow();
  } catch (error) {
    Object.assign(post, { state: 'failed', error: isConnectionProblem(error) ? t('chat.offline') : (error as Error).message });
  }
}

// One after the other, so that they arrive in the order they were written.
let last: Promise<void> = Promise.resolve();
function queue(post: OutgoingPost): void { last = last.then(() => outbox.includes(post) ? save(post) : undefined); }

export function sendPost(goalId: string, replyTo: string | null, body: string): void {
  const id = `post_${crypto.randomUUID()}`;
  outbox.push({ id, goalId, replyTo, body, createdAt: new Date().toISOString(), state: 'sending', error: '', messageId: null });
  // The reactive one, so that the page sees what happens to it.
  queue(outbox.find(post => post.id === id)!);
}

export function sendAgain(post: OutgoingPost): void {
  Object.assign(post, { state: 'sending', error: '' });
  queue(post);
}

export function takeBack(post: OutgoingPost): void {
  const draft = draftOf(post.goalId, post.replyTo);
  saveDraft(post.goalId, post.replyTo, draft.trim() ? `${post.body}\n\n${draft}` : post.body);
  outbox.splice(outbox.indexOf(post), 1);
}

export interface Mention { ref: string; label: string; text: string }

// An agent with only the name of its app hears its handle, such as @claude-code. Others hear their name.
export function mentionsFor(goalId: string, typed: string): Mention[] {
  const wanted = typed.toLowerCase();
  const own = me(goalId);
  const found: Mention[] = [];
  for (const ref of peopleFor(goalId)) {
    const person = parsePerson(ref);
    if (!person || (own && samePerson(ref, own))) continue;
    const isApp = person.kind === 'agent' && hasFixedName({ provider: person.provider!, name: person.name });
    const text = isApp ? person.provider! : person.name;
    if (![text, ...person.name.split(/\s+/)].some(word => word.toLowerCase().startsWith(wanted))) continue;
    if (!found.some(other => other.text.toLowerCase() === text.toLowerCase())) found.push({ ref, text, label: personText(ref) || personLabel(ref) });
    if (found.length === MENTIONS) break;
  }
  return found;
}
