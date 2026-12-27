// The chat of the active goal: the posts of its task chats, read from GET /api/chats while the
// panel is open. Read-only: agents post through the goaal_chat_* tools.
//
// State (`chat`, reactive): open, goalId (whose chats are loaded), threads (null until the first
//   answer), postId (the post whose thread is open; null shows every post), focusId (a post to
//   mark in that thread), error, onCall (agents watching the goal; empty from older servers).
// Actions: toggleChat(), closeChat(), openThread(postId | null, focusId?).
import { reactive, watch } from 'vue';
import { apiFetch } from '../local-api.ts';
import type { ChatHistory, ChatHistoryThread, ChatOnCall } from '../../../core/src/shared/types.ts';
import { activeTab } from './store.ts';

// /api/events does not serve the hosted site, so the open panel polls, like the goals do.
const POLL_MS = 3000;

export interface ChatState {
  open: boolean;
  goalId: string | null;
  threads: ChatHistoryThread[] | null;
  postId: string | null;
  focusId: string | null;
  error: string | null;
  onCall: ChatOnCall[];
}

export const chat = reactive<ChatState>({ open: false, goalId: null, threads: null, postId: null, focusId: null, error: null, onCall: [] });

export function toggleChat(): void { chat.open = !chat.open; }
export function closeChat(): void { chat.open = false; }
export function openThread(postId: string | null, focusId: string | null = null): void {
  Object.assign(chat, { postId, focusId: postId ? focusId : null });
}

let revision = -1;

async function fetchHistory(goalId: string): Promise<ChatHistory> {
  let response: Response;
  try { response = await apiFetch(`/api/chats?goalId=${encodeURIComponent(goalId)}`); }
  catch { throw new Error('Could not reach goaal on this computer. Trying again…'); }
  if (response.status === 404) throw new Error('Update goaal on this computer to see chats here.');
  if (!response.ok) throw new Error('Could not load the chats. Trying again…');
  return response.json() as Promise<ChatHistory>;
}

// Polls one goal until `isCurrent` says the panel closed or moved to another goal.
async function follow(goalId: string, isCurrent: () => boolean): Promise<void> {
  while (isCurrent()) {
    try {
      const history = await fetchHistory(goalId);
      if (!isCurrent()) return;
      chat.error = null;
      // Last checks move on without a new revision, so this is read every time.
      chat.onCall = Array.isArray(history.onCall) ? history.onCall : [];
      if (history.revision !== revision) {
        revision = history.revision;
        chat.threads = history.threads;
      }
    } catch (error) {
      if (!isCurrent()) return;
      chat.error = (error as Error).message;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

watch(() => chat.open ? activeTab.value.id : null, (goalId, _previous, onCleanup) => {
  if (!goalId) return;
  let current = true;
  onCleanup(() => { current = false; });
  // Start fresh each time, so one goal's chats never show under another.
  Object.assign(chat, { goalId, threads: null, postId: null, focusId: null, error: null, onCall: [] });
  revision = -1;
  void follow(goalId, () => current);
});
