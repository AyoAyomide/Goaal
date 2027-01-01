// The chat of the active goal: the posts of its task chats, read from GET /api/chats while the
// panel is open. Read-only: agents post through the goaal_chat_* tools.
//
// State (`chat`, reactive): open, goalId (whose chats are loaded), threads (null until the first
//   answer), postId (the post whose thread is open; null shows every post), focusId (a post to
//   mark in that thread), error, onCall (agents watching the goal; empty from older servers).
//   Only part of a long chat is loaded: `limit` newest posts, those with all words of `search` if
//   it is set, and the open thread. found: the IDs of the posts for the list (null from older
//   servers, which send every post and can't search). more: there are older posts.
// Actions: toggleChat(), closeChat(), openThread(postId | null, focusId?), showOlder(),
//   searchPosts(text).
import { APP_OFFLINE } from './connection-problem.ts';
import { reactive, watch } from 'vue';
import { apiFetch, inCloud, pollEvery } from '../local-api.ts';
import { newsOf, untilNews } from '../news.ts';
import type { ChatHistory, ChatHistoryThread, ChatOnCall } from '../../../server/src/shared/types.ts';
import { activeTab, whenGoalsHidden } from './store.ts';

// How often the open panel asks while there is no socket (news.ts).
const POLL_MS = 3000;
const PAGE = 50;

export interface ChatState {
  open: boolean;
  goalId: string | null;
  threads: ChatHistoryThread[] | null;
  postId: string | null;
  focusId: string | null;
  error: string | null;
  onCall: ChatOnCall[];
  limit: number;
  search: string;
  found: Set<string> | null;
  more: boolean;
}

const empty = () => ({ threads: null, postId: null, focusId: null, error: null, onCall: [], limit: PAGE, search: '', found: null, more: false });
export const chat = reactive<ChatState>({ open: false, goalId: null, ...empty() });

export function toggleChat(): void { chat.open = !chat.open; }
export function closeChat(): void { chat.open = false; }
export function openThread(postId: string | null, focusId: string | null = null): void {
  Object.assign(chat, { postId, focusId: postId ? focusId : null });
}
export function showOlder(): void { chat.limit += PAGE; }
export function searchPosts(text: string): void { Object.assign(chat, { search: text.trim(), limit: PAGE }); }

// What is asked for, and what the threads on screen are an answer to.
const query = (): string => new URLSearchParams({
  limit: String(chat.limit), ...(chat.postId ? { post: chat.postId } : {}), ...(chat.search ? { search: chat.search } : {}),
}).toString();
let shown = '';
// Ends the wait between two polls.
let wake = (): void => {};
watch(query, () => wake());

async function fetchHistory(goalId: string, asked: string): Promise<ChatHistory> {
  let response: Response;
  try { response = await apiFetch(`/api/chats?goalId=${encodeURIComponent(goalId)}&${asked}`); }
  catch { throw new Error(`${APP_OFFLINE} Trying again…`); }
  if (response.status === 404) throw new Error('Update goaal on this computer to see chats here.');
  if (!response.ok) throw new Error('Could not load the chats. Trying again…');
  return response.json() as Promise<ChatHistory>;
}

// Polls one goal until `isCurrent` says the panel closed or moved to another goal.
async function follow(goalId: string, isCurrent: () => boolean): Promise<void> {
  while (isCurrent()) {
    const asked = query();
    const known = newsOf.chats(goalId);
    // When an agent on call changes by the clock alone, so that no news comes.
    let lookAgainAt = Infinity;
    try {
      const history = await fetchHistory(goalId, asked);
      if (!isCurrent()) return;
      // Something else was asked for in the meantime.
      if (asked !== query()) continue;
      chat.error = null;
      if (history.lookAgainMs) lookAgainAt = Date.now() + history.lookAgainMs;
      // Last checks move on without a new revision, so this is read every time.
      chat.onCall = Array.isArray(history.onCall) ? history.onCall : [];
      if (`${history.revision} ${asked}` !== shown) {
        shown = `${history.revision} ${asked}`;
        Object.assign(chat, { threads: history.threads, found: history.found ? new Set(history.found) : null, more: history.more ?? false });
      }
    } catch (error) {
      if (!isCurrent()) return;
      chat.error = (error as Error).message;
    }
    const failed = chat.error !== null;
    // Online, a page in the background does not ask.
    const isNew = (waited: boolean): boolean => !isCurrent() || (!(inCloud && document.hidden) && ((failed && waited) || newsOf.chats(goalId) !== known || Date.now() >= lookAgainAt));
    do if (asked === query()) await untilNews(isNew, pollEvery(POLL_MS), end => { wake = end; });
    while (inCloud && document.hidden && isCurrent() && asked === query());
  }
}

whenGoalsHidden(() => Object.assign(chat, { open: false, goalId: null, ...empty() }));

watch(() => chat.open ? activeTab.value.id : null, (goalId, _previous, onCleanup) => {
  if (!goalId) return;
  let current = true;
  onCleanup(() => { current = false; });
  // Start fresh each time, so one goal's chats never show under another.
  Object.assign(chat, { goalId, ...empty() });
  shown = '';
  void follow(goalId, () => current);
});
