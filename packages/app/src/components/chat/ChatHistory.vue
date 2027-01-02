<!--
  The chat of the active goal (opened by #btn-chat on the map): the posts of its task chats,
  newest first, like a social feed. A post's reply count opens its thread: the post on top and
  its replies under it, oldest first. A long chat shows its newest posts, with a button for older
  ones and a search field. Whoever can edit the goal writes in the box at the bottom (ChatBox.vue): to the whole
  goal, or in a thread under its post. Agents post through the goaal_chat_* tools.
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
import { canEdit } from '../../app/access.ts';
import { chat, closeChat, openThread, outbox, searchPosts, showOlder } from '../../app/chat.ts';
import type { OutgoingPost } from '../../app/chat.ts';
import { sendAgain, takeBack } from '../../app/chat-write.ts';
import { names as peopleNames } from '../../app/people-names.ts';
import { t } from '../../i18n/index.ts';
import { activeTab } from '../../app/store.ts';
import { addMentions, agentNames, author, memberName, newestFirst, onCallDetail, orList, replyCounts, replyThread, skillsOf } from '../../chat-posts.ts';
import type { ChatHistoryMessage, ChatHistoryThread } from '../../../../server/src/shared/types.ts';
import ChatSending from './ChatSending.vue';
import ChatBox from './ChatBox.vue';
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
// Anyone here can be named, in every chat.
const everyone = computed(() => [...new Set([...(chat.threads ?? []).flatMap(agentNames), ...(chat.onCall ?? []).map(entry => entry.name), ...Object.values(peopleNames.byId)])].filter(Boolean));
const info = computed(() => new Map<string, ChatInfo>((chat.threads ?? []).map(thread => [thread.id, {
  names: everyone.value,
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

// Only whoever can change the goal writes here. An older server takes no messages.
const mayWrite = computed(() => canEdit.value && chat.maxLength !== null);
const box = ref<{ focus(): void } | null>(null);
const under = computed(() => {
  const post = openChat.value && threadPosts.value[0]?.message;
  if (!post) return undefined;
  const { kind, name, from } = author(post);
  return kind === 'user' && !from ? t('chat.underYours') : t('chat.under', { name });
});
// A person's own words need no tag when they go to everyone, or answer a post.
const hasNoTag = (message: ChatHistoryMessage, thread: ChatHistoryThread): boolean =>
  message.author.kind === 'user' && (message.type === 'answer' || (message.type === 'request' && thread.taskId === activeTab.value.tree.id));

// What this person wrote, and is not in the chat yet: the newest first in the list, and the oldest first in a thread.
const sending = computed(() => {
  const known = new Set((chat.threads ?? []).flatMap(thread => thread.messages.flatMap(message => [message.id, message.sentAs])));
  const here = new Set(threadPosts.value.map(({ message }) => message.id));
  const waiting = outbox.filter(post => post.goalId === chat.goalId && !known.has(post.id) && !(post.messageId && known.has(post.messageId)));
  return openChat.value ? waiting.filter(post => post.replyTo && here.has(post.replyTo)) : [...waiting].reverse();
});
const asMessage = ({ id, replyTo, body, createdAt }: OutgoingPost): ChatHistoryMessage => ({ id, author: { kind: 'user', id: 'user' }, type: replyTo ? 'answer' : 'request', createdAt, replyTo, body });
const outgoingHtml = ({ body }: OutgoingPost): string | null => renderMarkdown.value && addMentions(renderMarkdown.value(body), everyone.value);
async function onSent(): Promise<void> {
  // Nobody finds what they just wrote among the results of a search.
  if (!openChat.value && chat.search) { searchText.value = ''; searchPosts(''); }
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = openChat.value ? scroller.value.scrollHeight : 0;
}
async function editAgain(post: OutgoingPost): Promise<void> {
  // A comment goes back to the box of its own thread.
  if (post.replyTo !== chat.postId) { isWriting = true; open(post.replyTo!, post.replyTo!, post.replyTo!); }
  takeBack(post);
  await nextTick();
  box.value?.focus();
}

// "Comment" opens the thread with the box ready.
let isWriting = false;
function comment(postId: string): void {
  if (postId === chat.postId) { box.value?.focus(); return; }
  isWriting = true;
  open(postId, postId, postId);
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
      if (isWriting && box.value) box.value.focus();
      else (backButton.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true });
      isWriting = false;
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
    class="chat-history fixed z-40 flex flex-col overflow-hidden bg-card text-ink outline-none select-text"
  >
    <header class="flex items-center gap-2 pl-4 pr-2 pt-2.5 pb-2 border-b border-line">
      <div class="flex-1 min-w-0">
        <h2 class="text-base font-bold tracking-tight">Chat</h2>
        <p class="text-xs text-muted truncate" :title="activeTab.tree.title">{{ activeTab.tree.title }}</p>
      </div>
      <Button text severity="secondary" aria-label="Close chat" class="p-2 w-auto h-auto rounded-full" @click="closeChat()">
        <template #icon><X class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
    </header>

    <section
      v-if="onCall.length"
      class="chat-on-call flex items-start gap-1.5 px-4 py-1.5 text-xs text-muted border-b border-line"
      aria-label="On call"
    >
      <BellRing class="w-3.5 h-3.5 mt-px shrink-0 text-muted" aria-hidden="true" />
      <p class="min-w-0">
        <span class="font-medium">On call:</span>
        <template v-for="({ entry, detail, title }, index) in onCall" :key="entry.agentId">
          {{ ' ' }}<span
            class="chat-on-call-agent"
            :class="entry.stale ? 'text-muted' : ''"
            :data-stale="entry.stale || undefined"
            :title="title"
          ><span :class="entry.stale ? '' : 'font-medium text-ink'">{{ entry.name }}</span> ({{ detail }})</span><template v-if="index < onCall.length - 1">,</template>
        </template>
      </p>
    </section>

    <div v-if="openChat" class="flex items-center gap-2 px-2 py-1.5 border-b border-line">
      <Button ref="backButton" text severity="secondary" aria-label="Back to chat" title="Back to chat" class="p-2 w-auto h-auto rounded-full" @click="back()">
        <template #icon><ArrowLeft class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <h3 class="text-sm font-semibold">Thread</h3>
    </div>

    <div v-else-if="chat.found && (chat.search || posts.length)" class="px-4 py-2 border-b border-line">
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
      <p v-if="!chat.threads" class="p-6 text-sm text-center text-muted"><template v-if="!chat.error">Loading posts…</template></p>

      <p v-else-if="!posts.length && !sending.length && chat.search" role="status" class="p-6 text-sm text-center text-muted">No posts have all of these words.</p>

      <div v-else-if="!posts.length && !sending.length" class="p-6 text-center">
        <p class="text-sm font-medium">No posts yet</p>
        <p class="mt-1 text-xs text-muted">{{ t(mayWrite ? 'chat.emptyWrite' : 'chat.empty') }}</p>
      </div>

      <ol v-else-if="openChat" class="chat-list chat-thread">
        <li v-for="({ message, reply }, index) in threadPosts" :key="message.id">
          <ChatPost
            :message="message"
            :html="html(message, openChat)"
            :replies="replies(message, openChat)"
            :parent-name="parentName(message, openChat)"
            :skills="skills(message, openChat)"
            :task-title="index === 0 && severalChats ? openChat.title : null"
            :now="now"
            :reply="reply"
            :line="line(index)"
            :highlighted="highlightId === message.id"
            :may-comment="mayWrite"
            :no-tag="hasNoTag(message, openChat)"
            @comment="comment(message.id)"
            @open-parent="openParent(message, openChat)"
            @open-replies="index === 0 ? showPost(message.id) : open(message.id, message.id, message.id)"
          >
            <div v-if="index === 0 && (needs.length || missing.length || notes.length)" class="chat-needs mt-2 space-y-1 text-xs">
              <p v-for="note in notes" :key="note" class="chat-shared-note rounded-lg px-2 py-1.5 text-ink bg-subtle">{{ note }}</p>
              <p v-if="needs.length" class="text-muted"><span class="font-medium">Needs:</span> {{ needs.join(', ') }}</p>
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
        <li v-for="post in sending" :key="post.id">
          <ChatPost :message="asMessage(post)" :html="outgoingHtml(post)" :replies="0" :parent-name="null" :now="now" reply no-tag is-new>
            <ChatSending :post="post" @again="sendAgain(post)" @edit="editAgain(post)" />
          </ChatPost>
        </li>
      </ol>

      <ol v-else class="chat-list divide-y divide-line">
        <li v-for="post in sending" :key="post.id">
          <ChatPost :message="asMessage(post)" :html="outgoingHtml(post)" :replies="0" :parent-name="null" :now="now" no-tag is-new>
            <ChatSending :post="post" @again="sendAgain(post)" @edit="editAgain(post)" />
          </ChatPost>
        </li>
        <li v-for="{ message, thread } in posts" :key="message.id">
          <ChatPost
            :message="message"
            :html="html(message, thread)"
            :replies="replies(message, thread)"
            :parent-name="parentName(message, thread)"
            :skills="skills(message, thread)"
            :task-title="severalChats ? thread.title : null"
            :now="now"
            :may-comment="mayWrite"
            :no-tag="hasNoTag(message, thread)"
            @comment="comment(message.id)"
            @open-parent="openParent(message, thread)"
            @open-replies="open(message.id, message.id, message.id)"
          />
        </li>
      </ol>

      <div v-if="chat.more && !openChat && posts.length" class="p-3 text-center">
        <Button text size="small" label="Show older posts" class="chat-older" @click="showOlder()" />
      </div>
    </div>

    <ChatBox v-if="mayWrite && chat.goalId && chat.threads" ref="box" :goal-id="chat.goalId" :post-id="openChat ? chat.postId : null" :under="under" :max-length="chat.maxLength!" @sent="onSent()" />
    <p v-else-if="chat.threads && !canEdit" class="px-4 py-2 text-xs text-center text-muted border-t border-line">{{ t('chat.look') }}</p>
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
    border: 1px solid var(--border-subtle, #E2E3DC);
    border-radius: 16px;
    box-shadow: 0 16px 48px rgba(17, 19, 26, 0.22);
  }
  .dark .chat-history { border-color: var(--border-subtle, rgba(255, 255, 255, 0.10)); }
}
.chat-body { margin-top: 2px; font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.chat-body.attachment-markdown :is(h1, h2, h3, h4, h5, h6) { font-size: 14px; }
.chat-body.attachment-markdown :is(p, ul, ol, pre, blockquote) { margin: 6px 0; }
.chat-body.attachment-markdown > :first-child { margin-top: 0; }
.chat-body.attachment-markdown > :last-child { margin-bottom: 0; }
/* Keep the line breaks people typed. */
.chat-body.attachment-markdown p { white-space: pre-line; }
.chat-body.attachment-markdown pre { padding: 10px; font-size: 12px; }
.chat-mention { color: var(--accent-primary, #059669); font-weight: 500; }
.dark .chat-mention { color: #34D399; }

.chat-post { transition: background-color 0.4s; }
.chat-post-highlight { background: var(--accent-primary-soft, rgba(5, 150, 105, 0.10)); }
.dark .chat-post-highlight { background: rgba(16, 185, 129, 0.14); }
/* A thread is drawn as a tree. A line runs down from the top post's avatar (centered at 36px), and
   each reply branches off it with a curve into its own avatar (left edge 56px, center 28px down). */
.chat-thread { --chat-line: var(--border-strong, #D2D5CD); }
.dark .chat-thread { --chat-line: var(--border-strong, rgba(255, 255, 255, 0.20)); }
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
