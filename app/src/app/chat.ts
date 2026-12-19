// Chat history of the active goal, read from GET /api/chats while the panel is open.
// Read-only: agents write chats through the goaal_chat_* tools.
//
// State (`chat`, reactive): open, goalId (whose chats are loaded), threads (null until the first
//   answer), selectedId (the chat being read; null shows the list), error.
// Getters: selectedThread.
// Actions: toggleChat(), closeChat(), selectThread(id | null).
import { computed, reactive, watch } from 'vue';
import { apiFetch } from '../local-api.ts';
import type { ChatHistory, ChatHistoryThread } from '../types.ts';
import { activeTab } from './store.ts';

// /api/events does not serve the hosted site, so the open panel polls, like the goals do.
const POLL_MS = 3000;

export interface ChatState {
  open: boolean;
  goalId: string | null;
  threads: ChatHistoryThread[] | null;
  selectedId: string | null;
  error: string | null;
}

export const chat = reactive<ChatState>({ open: false, goalId: null, threads: null, selectedId: null, error: null });

export const selectedThread = computed<ChatHistoryThread | null>(() =>
  chat.threads?.find(thread => thread.id === chat.selectedId) ?? null);

export function toggleChat(): void { chat.open = !chat.open; }
export function closeChat(): void { chat.open = false; }
export function selectThread(id: string | null): void { chat.selectedId = id; }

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
      if (history.revision !== revision) {
        const first = chat.threads === null;
        revision = history.revision;
        chat.threads = history.threads;
        // With a single chat there is nothing to choose from.
        if (first && history.threads.length === 1) chat.selectedId = history.threads[0].id;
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
  Object.assign(chat, { goalId, threads: null, selectedId: null, error: null });
  revision = -1;
  void follow(goalId, () => current);
});
