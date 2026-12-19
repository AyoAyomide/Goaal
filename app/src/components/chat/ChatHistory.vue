<!--
  Chat history of the active goal (opened by #btn-chat on the map). A goal with several chats
  lists them first. Not modal, so the map and goal tabs stay usable beside it; on phones it
  fills the screen. Escape is handled in App.vue.
  The only v-html here is renderMarkdown() output, which is sanitized.
-->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import Button from 'primevue/button';
import { ArrowLeft, ChevronRight, X } from '@lucide/vue';
import { chat, closeChat, selectedThread, selectThread } from '../../app/chat.ts';
import { parseAgentId } from '../../agent-identity.ts';
import { activeTab } from '../../app/store.ts';
import type { ChatHistoryMessage, ChatHistoryThread } from '../../types.ts';
import '../../styles/attachments.css';

const panel = ref<HTMLElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
// Loaded on first use (see rich-text.ts); messages show as plain text until then.
const renderMarkdown = shallowRef<((content: string) => string) | null>(null);

const heading = computed(() => selectedThread.value?.title ?? activeTab.value.tree.title);
const canGoBack = computed(() => selectedThread.value !== null && (chat.threads?.length ?? 0) > 1);

// Messages never change once written, so each is rendered once.
const rendered = new Map<string, string>();
function html(message: ChatHistoryMessage): string | null {
  if (!renderMarkdown.value) return null;
  let value = rendered.get(message.id);
  if (value === undefined) rendered.set(message.id, value = renderMarkdown.value(message.body));
  return value;
}

const AUTHORS = { user: 'You', agent: 'Agent', tool: 'Tool' } as const;
// Agents show the name and provider they signed in with; older messages just say Agent.
const agent = (message: ChatHistoryMessage) => message.author.kind === 'agent' ? parseAgentId(message.author.id) : null;
const words = (value: string): string => value.replace('_', ' ');
const time = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const count = (thread: ChatHistoryThread): string => `${thread.messages.length} ${thread.messages.length === 1 ? 'message' : 'messages'}`;

function scrollToLatest(): void {
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight;
}

watch(() => chat.open, async open => {
  if (open) {
    if (!renderMarkdown.value) {
      import('../../app/rich-text.ts').then(module => { renderMarkdown.value = module.renderMarkdown; }, () => { /* plain text stays */ });
    }
    await nextTick();
    panel.value?.focus();
  } else {
    rendered.clear();
    document.getElementById('btn-chat')?.focus();
  }
});

// Open a chat at its latest message, and follow new ones unless the reader scrolled up.
watch(
  () => [selectedThread.value?.id, selectedThread.value?.messages.length, renderMarkdown.value] as const,
  async ([id], [previousId]) => {
    const el = scroller.value;
    const atEnd = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    await nextTick();
    if (!id) { if (previousId && scroller.value) scroller.value.scrollTop = 0; }
    else if (id !== previousId || atEnd) scrollToLatest();
  },
);
</script>

<template>
  <section
    v-if="chat.open"
    id="chat-history"
    ref="panel"
    role="dialog"
    aria-label="Chat history"
    tabindex="-1"
    class="chat-history fixed z-40 flex flex-col overflow-hidden bg-white dark:bg-neutral-900 text-slate-800 dark:text-neutral-200 outline-none select-text"
  >
    <header class="flex items-center gap-2 px-3 py-2.5 border-b border-slate-200 dark:border-neutral-700">
      <Button v-if="canGoBack" text severity="secondary" aria-label="Back to all chats" class="p-2 w-auto h-auto rounded-lg" @click="selectThread(null)">
        <template #icon><ArrowLeft class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <div class="flex-1 min-w-0 pl-1">
        <h2 class="text-sm font-semibold">Chat history</h2>
        <p class="text-xs text-slate-500 dark:text-neutral-400 truncate" :title="heading">{{ heading }}</p>
      </div>
      <Button text severity="secondary" aria-label="Close chat history" class="p-2 w-auto h-auto rounded-lg" @click="closeChat()">
        <template #icon><X class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
    </header>

    <p v-if="chat.error" role="alert" class="px-4 py-2 text-xs text-amber-800 bg-amber-50 dark:text-amber-200 dark:bg-amber-950/60">{{ chat.error }}</p>

    <div ref="scroller" tabindex="0" aria-label="Messages" role="region" class="flex-1 min-h-0 overflow-y-auto overscroll-contain">
      <p v-if="!chat.threads" class="p-6 text-sm text-center text-slate-500 dark:text-neutral-400"><template v-if="!chat.error">Loading chats…</template></p>

      <div v-else-if="!chat.threads.length" class="p-6 text-center">
        <p class="text-sm font-medium">No chats for this goal yet</p>
        <p class="mt-1 text-xs text-slate-500 dark:text-neutral-400">When an AI assistant works on this goal through a Goaal chat, the messages appear here.</p>
      </div>

      <ol v-else-if="selectedThread" class="p-3 space-y-3">
        <li
          v-for="message in selectedThread.messages"
          :key="message.id"
          :data-chat-message="message.id"
          class="rounded-xl px-3 py-2 border"
          :class="message.author.kind === 'user'
            ? 'ml-6 bg-indigo-50 border-indigo-100 dark:bg-indigo-950/50 dark:border-indigo-900'
            : 'mr-6 bg-slate-50 border-slate-200 dark:bg-neutral-800/60 dark:border-neutral-700'"
        >
          <p class="flex flex-wrap items-baseline gap-x-2 text-[11px] text-slate-500 dark:text-neutral-400">
            <span class="font-semibold text-slate-700 dark:text-neutral-200" :title="message.author.id">{{ agent(message)?.name ?? AUTHORS[message.author.kind] }}</span>
            <span v-if="agent(message)">@{{ agent(message)!.provider }}</span>
            <span>{{ message.type }}</span>
            <time :datetime="message.createdAt" class="ml-auto">{{ time(message.createdAt) }}</time>
          </p>
          <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown output is sanitized by DOMPurify. -->
          <div v-if="html(message) !== null" class="chat-body attachment-markdown" v-html="html(message)" />
          <div v-else class="chat-body whitespace-pre-wrap">{{ message.body }}</div>
        </li>
      </ol>

      <ul v-else class="p-2">
        <li v-for="thread in chat.threads" :key="thread.id">
          <button
            type="button"
            class="w-full flex items-center gap-2 px-3 py-2.5 rounded-xl text-left hover:bg-slate-100 dark:hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
            @click="selectThread(thread.id)"
          >
            <span class="flex-1 min-w-0">
              <span class="block text-sm font-medium truncate">{{ thread.title }}</span>
              <span class="block text-xs text-slate-500 dark:text-neutral-400">{{ words(thread.status) }} · {{ count(thread) }} · {{ time(thread.updatedAt) }}</span>
            </span>
            <ChevronRight class="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style>
/* Phones: the whole screen. Wider: a card above the zoom bar, below the header. */
.chat-history { inset: 0; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
@media (min-width: 640px) {
  .chat-history {
    inset: auto calc(1rem + env(safe-area-inset-right)) calc(4.75rem + env(safe-area-inset-bottom)) auto;
    width: 400px;
    height: min(640px, calc(100dvh - 12.25rem));
    padding: 0;
    border: 1px solid #e2e8f0;
    border-radius: 16px;
    box-shadow: 0 16px 48px #0003;
  }
  .dark .chat-history { border-color: #404040; }
}
.chat-body { margin-top: 4px; font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.chat-body.attachment-markdown :is(h1, h2, h3, h4, h5, h6) { font-size: 14px; }
.chat-body.attachment-markdown :is(p, ul, ol, pre, blockquote) { margin: 6px 0; }
.chat-body.attachment-markdown > :last-child { margin-bottom: 0; }
/* Keep the line breaks people typed. */
.chat-body.attachment-markdown p { white-space: pre-line; }
.chat-body.attachment-markdown pre { padding: 10px; font-size: 12px; }
</style>
