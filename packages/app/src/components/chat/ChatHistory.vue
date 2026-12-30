<!--
  The chat of the active goal (opened by #btn-chat on the map): the posts of its task chats,
  newest first, like a social feed. A post's reply count opens its thread: the post on top and
  its replies under it, oldest first. A long chat shows its newest posts, with a button for older
  ones and a search field. Read-only: agents post through the goaal_chat_* tools.
  Not modal, so the map and goal tabs stay usable beside it; on phones it fills the screen.
  Escape is handled in App.vue.
  Agents that stated skills show them after their handle. A line under the header names the
  agents on call (hidden when there are none), and a thread's top post lists the skills its task
  needs, with a note when no agent in the chat has some of them.
  Post bodies are renderMarkdown() output (sanitized), with mentions added on text nodes.
-->
<script setup lang="ts">
import ProblemLine from '../shell/ProblemLine.vue';
import { isConnectionProblem } from '../../app/connection-problem.ts';
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { ArrowLeft, BellRing, TriangleAlert, X } from '@lucide/vue';
import { chat, closeChat, openThread, searchPosts, showOlder } from '../../app/chat.ts';
import { activeTab } from '../../app/store.ts';
import { addMentions, agentNames, author, memberName, newestFirst, onCallDetail, orList, replyCounts, replyThread, skillsOf } from '../../chat-posts.ts';
import type { ChatHistoryMessage, ChatHistoryThread } from '../../../../server/src/shared/types.ts';
import ChatPost from './ChatPost.vue';
import '../../styles/attachments.css';

const panel = ref<HTMLElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
const backButton = ref<{ $el: HTMLElement } | null>(null);
// Loaded on first use (see rich-text.ts); posts show as plain text until then.
const renderMarkdown = shallowRef<((content: string) => string) | null>(null);

// Relative times ("5m") move on while the panel is open.
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => clearInterval(clock));

const posts = computed(() => newestFirst(chat.threads ?? []).filter(({ message }) => !chat.found || chat.found.has(message.id)));

// Asked for once typing pauses.
const searchText = ref('');
let searchTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(searchTimer));
watch(searchText, text => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (text.trim() === chat.search) return;
    if (scroller.value) scroller.value.scrollTop = 0;
    searchPosts(text);
  }, 200);
});
// Another goal starts without a search.
watch(() => [chat.open, chat.goalId], () => { clearTimeout(searchTimer); searchText.value = ''; });
// With one chat, every post belongs to it, so naming the task says nothing.
const severalChats = computed(() => (chat.threads?.length ?? 0) > 1);

// The open thread: its chat and its posts. A post that is gone (another goal) shows the list.
const openChat = computed<ChatHistoryThread | null>(() => chat.postId
  ? chat.threads?.find(thread => thread.messages.some(message => message.id === chat.postId)) ?? null
  : null);
const threadPosts = computed(() => openChat.value && chat.postId ? replyThread(openChat.value, chat.postId) : []);

// Per chat: agent names (for mentions), reply counts, and messages by ID (for "Replying to").
interface ChatInfo { names: string[]; replies: Map<string, number>; byId: Map<string, ChatHistoryMessage> }
const info = computed(() => new Map<string, ChatInfo>((chat.threads ?? []).map(thread => [thread.id, {
  names: agentNames(thread),
  replies: replyCounts(thread),
  byId: new Map(thread.messages.map(message => [message.id, message])),
}])));

// Messages never change once written, so each is rendered once (again if a new agent joins).
const rendered = new Map<string, string>();
function html(message: ChatHistoryMessage, thread: ChatHistoryThread): string | null {
  if (!renderMarkdown.value) return null;
  const names = info.value.get(thread.id)?.names ?? [];
  const key = `${message.id}\n${names.join('\n')}`;
  let value = rendered.get(key);
  if (value === undefined) rendered.set(key, value = addMentions(renderMarkdown.value(message.body), names));
  return value;
}

const skills = (message: ChatHistoryMessage, thread: ChatHistoryThread): string[] => skillsOf(message, thread, chat.onCall);
// Older servers send none of these.
const needs = computed(() => openChat.value?.needs ?? []);
const missing = computed(() => openChat.value?.missingSkills ?? []);
const onCall = computed(() => (chat.onCall ?? []).map(entry => ({
  entry,
  detail: onCallDetail(entry, now.value),
  title: [`${entry.name} @${entry.provider}`, entry.skills?.length ? `Skills: ${entry.skills.join(', ')}` : '',
    `On call until ${new Date(entry.endsAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`].filter(Boolean).join('\n'),
})));

// What to say about a shared chat, under its top post.
const notes = computed(() => {
  const thread = openChat.value;
  if (!thread) return [];
  return [
    thread.needsUserOk ? `${thread.startedBy ? `${memberName(thread.startedBy)} started this.` : 'Another member wants this done.'} Your agents wait until you tell one to go ahead.` : '',
    thread.trimmed ? 'Older posts were too big to share. They stay on the computers that have them.' : '',
    thread.taskDeleted ? 'This task was deleted. Its chat is kept.' : '',
  ].filter(Boolean);
});

const replies = (message: ChatHistoryMessage, thread: ChatHistoryThread): number => message.replies ?? info.value.get(thread.id)?.replies.get(message.id) ?? 0;
function parent(message: ChatHistoryMessage, thread: ChatHistoryThread): ChatHistoryMessage | null {
  return message.replyTo ? info.value.get(thread.id)?.byId.get(message.replyTo) ?? null : null;
}
function parentName(message: ChatHistoryMessage, thread: ChatHistoryThread): string | null {
  const found = parent(message, thread);
  return found ? author(found).name : null;
}

// "Replying to" opens the parent's thread, at this reply.
function openParent(message: ChatHistoryMessage, thread: ChatHistoryThread): void {
  const found = parent(message, thread);
  if (found) open(found.id, message.id, message.id);
}

// The line joining a post to its replies in a thread.
function line(index: number): 'below' | 'through' | 'end' | null {
  const list = threadPosts.value;
  const nextIsReply = list[index + 1]?.reply ?? false;
  if (!list[index].reply) return nextIsReply ? 'below' : null;
  return nextIsReply ? 'through' : 'end';
}

// The post a thread was opened from, to return to on Back, and where the list was.
let openedFrom: string | null = null;
let listScroll = 0;
function open(postId: string, focusId: string, from: string): void {
  if (!chat.postId) listScroll = scroller.value?.scrollTop ?? 0;
  openedFrom = from;
  openThread(postId, focusId);
}
async function back(): Promise<void> {
  openThread(null);
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = listScroll;
  const post = openedFrom ? scroller.value?.querySelector<HTMLElement>(`[data-chat-message="${CSS.escape(openedFrom)}"] .chat-replies`) : null;
  (post ?? panel.value)?.focus({ preventScroll: true });
}

// A focused post (the one a thread was opened at) stays marked for a moment.
const highlightId = ref<string | null>(null);
let highlightTimer: ReturnType<typeof setTimeout> | undefined;

function showPost(id: string): void {
  const post = scroller.value?.querySelector<HTMLElement>(`[data-chat-message="${CSS.escape(id)}"]`);
  if (!post) return;
  if (id !== chat.postId) {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    post.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
  }
  highlightId.value = id;
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => { highlightId.value = null; }, 2000);
}

// Immediate: App.vue may mount this panel only when the chat first opens.
watch(() => chat.open, async (open, wasOpen) => {
  if (open) {
    if (!renderMarkdown.value) {
      import('../../app/rich-text.ts').then(module => { renderMarkdown.value = module.renderMarkdown; }, () => { /* plain text stays */ });
    }
    now.value = Date.now();
    clock = setInterval(() => { now.value = Date.now(); }, 30_000);
    await nextTick();
    panel.value?.focus();
  } else if (wasOpen) {
    clearInterval(clock);
    rendered.clear();
    document.getElementById('btn-chat')?.focus();
  }
}, { immediate: true });

// The list opens at the top and stays there for new posts, unless the reader scrolled down:
// then new posts above do not move what they are reading. A thread opens at its top post and
// follows new replies at the end, unless the reader scrolled up.
watch(
  () => [chat.postId, posts.value[0]?.message.id, posts.value.length, threadPosts.value.length, renderMarkdown.value] as const,
  async ([postId, newest], [previousId, previousNewest]) => {
    const el = scroller.value;
    const atTop = !el || el.scrollTop < 80;
    const atEnd = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    await nextTick();
    const list = scroller.value;
    if (!list) return;
    if (postId !== previousId) {
      if (!postId) return;
      list.scrollTop = 0;
      (backButton.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true });
      if (chat.focusId) showPost(chat.focusId);
    } else if (!postId) {
      // Older posts go below what is being read.
      if (newest === previousNewest) return;
      list.scrollTop = atTop ? 0 : list.scrollHeight - fromBottom;
    } else if (atEnd && !highlightId.value) {
      list.scrollTop = list.scrollHeight;
    }
  },
);
</script>

<template>
  <section
    v-if="chat.open"
    id="chat-history"
    ref="panel"
    role="dialog"
    aria-label="Chat"
    tabindex="-1"
    class="chat-history fixed z-40 flex flex-col overflow-hidden bg-white dark:bg-neutral-900 text-slate-800 dark:text-neutral-200 outline-none select-text"
  >
    <header class="flex items-center gap-2 pl-4 pr-2 pt-2.5 pb-2 border-b border-slate-200 dark:border-neutral-800">
      <div class="flex-1 min-w-0">
        <h2 class="text-base font-bold tracking-tight">Chat</h2>
        <p class="text-xs text-slate-500 dark:text-neutral-400 truncate" :title="activeTab.tree.title">{{ activeTab.tree.title }}</p>
      </div>
      <Button text severity="secondary" aria-label="Close chat" class="p-2 w-auto h-auto rounded-full" @click="closeChat()">
        <template #icon><X class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
    </header>

    <section
      v-if="onCall.length"
      class="chat-on-call flex items-start gap-1.5 px-4 py-1.5 text-xs text-slate-600 dark:text-neutral-300 border-b border-slate-200 dark:border-neutral-800"
      aria-label="On call"
    >
      <BellRing class="w-3.5 h-3.5 mt-px shrink-0 text-slate-400 dark:text-neutral-500" aria-hidden="true" />
      <p class="min-w-0">
        <span class="font-medium">On call:</span>
        <template v-for="({ entry, detail, title }, index) in onCall" :key="entry.agentId">
          {{ ' ' }}<span
            class="chat-on-call-agent"
            :class="entry.stale ? 'text-slate-500 dark:text-neutral-400' : ''"
            :data-stale="entry.stale || undefined"
            :title="title"
          ><span :class="entry.stale ? '' : 'font-medium text-slate-800 dark:text-neutral-100'">{{ entry.name }}</span> ({{ detail }})</span><template v-if="index < onCall.length - 1">,</template>
        </template>
      </p>
    </section>

    <div v-if="openChat" class="flex items-center gap-2 px-2 py-1.5 border-b border-slate-200 dark:border-neutral-800">
      <Button ref="backButton" text severity="secondary" aria-label="Back to chat" title="Back to chat" class="p-2 w-auto h-auto rounded-full" @click="back()">
        <template #icon><ArrowLeft class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <h3 class="text-sm font-semibold">Thread</h3>
    </div>

    <div v-else-if="chat.found && (chat.search || posts.length)" class="px-4 py-2 border-b border-slate-200 dark:border-neutral-800">
      <InputText v-model="searchText" type="search" class="chat-search w-full text-sm" placeholder="Search posts" aria-label="Search posts" autocomplete="off" maxlength="200" />
    </div>

    <ProblemLine v-if="chat.error && isConnectionProblem(chat.error)" :text="chat.error" :offline="chat.error" class="px-4 py-2" />
    <p v-else-if="chat.error" role="alert" class="px-4 py-2 text-xs text-amber-800 bg-amber-50 dark:text-amber-200 dark:bg-amber-950/60">{{ chat.error }}</p>

    <div
      id="chat-posts"
      ref="scroller"
      tabindex="0"
      role="region"
      :aria-label="openChat ? 'Thread' : 'Posts'"
      class="flex-1 min-h-0 overflow-y-auto overscroll-contain"
    >
      <p v-if="!chat.threads" class="p-6 text-sm text-center text-slate-500 dark:text-neutral-400"><template v-if="!chat.error">Loading posts…</template></p>

      <p v-else-if="!posts.length && chat.search" role="status" class="p-6 text-sm text-center text-slate-500 dark:text-neutral-400">No posts have all of these words.</p>

      <div v-else-if="!posts.length" class="p-6 text-center">
        <p class="text-sm font-medium">No posts yet</p>
        <p class="mt-1 text-xs text-slate-500 dark:text-neutral-400">When an AI assistant works on this goal through a Goaal chat, its posts appear here.</p>
      </div>

      <ol v-else-if="openChat" class="chat-list chat-thread">
        <li v-for="({ message, reply }, index) in threadPosts" :key="message.id">
          <ChatPost
            :message="message"
            :thread="openChat"
            :html="html(message, openChat)"
            :replies="replies(message, openChat)"
            :parent-name="parentName(message, openChat)"
            :skills="skills(message, openChat)"
            :task-title="index === 0 && severalChats ? openChat.title : null"
            :now="now"
            :reply="reply"
            :line="line(index)"
            :highlighted="highlightId === message.id"
            @open-parent="openParent(message, openChat)"
            @open-replies="index === 0 ? showPost(message.id) : open(message.id, message.id, message.id)"
          >
            <div v-if="index === 0 && (needs.length || missing.length || notes.length)" class="chat-needs mt-2 space-y-1 text-xs">
              <p v-for="note in notes" :key="note" class="chat-shared-note rounded-lg px-2 py-1.5 text-slate-700 bg-slate-100 dark:text-neutral-200 dark:bg-neutral-800">{{ note }}</p>
              <p v-if="needs.length" class="text-slate-600 dark:text-neutral-300"><span class="font-medium">Needs:</span> {{ needs.join(', ') }}</p>
              <p
                v-if="missing.length"
                class="chat-missing flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-amber-900 bg-amber-50 dark:text-amber-100 dark:bg-amber-950/50"
              >
                <TriangleAlert class="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
                <span>No agent here has {{ orList(missing) }} yet. This task will wait.</span>
              </p>
            </div>
          </ChatPost>
        </li>
      </ol>

      <ol v-else class="chat-list divide-y divide-slate-200 dark:divide-neutral-800">
        <li v-for="{ message, thread } in posts" :key="message.id">
          <ChatPost
            :message="message"
            :thread="thread"
            :html="html(message, thread)"
            :replies="replies(message, thread)"
            :parent-name="parentName(message, thread)"
            :skills="skills(message, thread)"
            :task-title="severalChats ? thread.title : null"
            :now="now"
            @open-parent="openParent(message, thread)"
            @open-replies="open(message.id, message.id, message.id)"
          />
        </li>
      </ol>

      <div v-if="chat.more && !openChat && posts.length" class="p-3 text-center">
        <Button text size="small" label="Show older posts" class="chat-older" @click="showOlder()" />
      </div>
    </div>

    <p class="px-4 py-2 text-[11px] text-center text-slate-500 dark:text-neutral-400 border-t border-slate-200 dark:border-neutral-800">Agents post here with Goaal chat tools.</p>
  </section>
</template>

<style>
/* Phones: the whole screen. Wider: a card above the zoom bar, below the header. */
.chat-history { inset: 0; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
@media (min-width: 640px) {
  .chat-history {
    inset: auto calc(1rem + env(safe-area-inset-right)) calc(4.75rem + env(safe-area-inset-bottom)) auto;
    width: min(440px, calc(100vw - 2rem));
    height: min(680px, calc(100dvh - 12.25rem));
    padding: 0;
    border: 1px solid #E4E2DC;
    border-radius: 16px;
    box-shadow: 0 16px 48px rgba(17, 19, 26, 0.22);
  }
  .dark .chat-history { border-color: #272B38; }
}
.chat-body { margin-top: 2px; font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.chat-body.attachment-markdown :is(h1, h2, h3, h4, h5, h6) { font-size: 14px; }
.chat-body.attachment-markdown :is(p, ul, ol, pre, blockquote) { margin: 6px 0; }
.chat-body.attachment-markdown > :first-child { margin-top: 0; }
.chat-body.attachment-markdown > :last-child { margin-bottom: 0; }
/* Keep the line breaks people typed. */
.chat-body.attachment-markdown p { white-space: pre-line; }
.chat-body.attachment-markdown pre { padding: 10px; font-size: 12px; }
.chat-mention { color: #4F46E5; font-weight: 500; }
.dark .chat-mention { color: #A5B4FC; }

.chat-post { transition: background-color 0.4s; }
.chat-post-highlight { background: #eef2ff; }
.dark .chat-post-highlight { background: #1e1b4b; }
/* A thread is drawn as a tree. A line runs down from the top post's avatar (centered at 36px), and
   each reply branches off it with a curve into its own avatar (left edge 56px, center 28px down). */
.chat-thread { --chat-line: #CBD5E1; }
.dark .chat-thread { --chat-line: #3E4559; }
.chat-line-below::before,
.chat-line-through::before {
  content: ''; position: absolute; left: 35px; width: 2px; background: var(--chat-line);
}
.chat-line-below::before { top: 56px; bottom: 0; border-radius: 1px 1px 0 0; }
.chat-line-through::before { top: 0; bottom: 0; }
.chat-post-reply::after {
  content: ''; position: absolute; left: 35px; top: 0; width: 21px; height: 28px;
  border-left: 2px solid var(--chat-line); border-bottom: 2px solid var(--chat-line); border-bottom-left-radius: 12px;
}
@media (prefers-reduced-motion: reduce) {
  .chat-post { transition: none; }
}
</style>
