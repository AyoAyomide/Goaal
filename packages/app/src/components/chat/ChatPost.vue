<!--
  One chat message as a post: avatar, name, handle, the agent's skills, time, type tag, body and
  a reply count. Used by ChatHistory.vue for the list of posts and for a thread. The default slot
  goes under the body (the thread's top post puts the task's needed skills there).
  The only v-html here is `html`, which is renderMarkdown() output (sanitized) with mentions
  added by addMentions() on text nodes.
-->
<script setup lang="ts">
import { computed } from 'vue';
import { MessageCircle, Wrench } from '@lucide/vue';
import { author, relativeTime } from '../../chat-posts.ts';
import type { ChatHistoryMessage, ChatHistoryThread } from '../../../../server/src/shared/types.ts';

const props = defineProps<{
  message: ChatHistoryMessage;
  thread: ChatHistoryThread;
  html: string | null;
  replies: number;
  parentName: string | null;
  now: number;
  // The skills the agent stated, shown small after its handle.
  skills?: string[];
  // When the goal has several chats, a post names the task it belongs to.
  taskTitle?: string | null;
  // In a thread, a reply sits one step in, under its parent.
  reply?: boolean;
  highlighted?: boolean;
  // The thin line that joins a post to its replies: from the avatar down, all the way through,
  // or from the top to the avatar.
  line?: 'below' | 'through' | 'end' | null;
}>();
defineEmits<{ openParent: []; openReplies: [] }>();

const who = computed(() => author(props.message));
const fullTime = computed(() => new Date(props.message.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));

const TAG_COLORS: Partial<Record<ChatHistoryMessage['type'], string>> = {
  error: 'text-red-700 bg-red-50 dark:text-red-300 dark:bg-red-950/60',
  completion: 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/60',
  question: 'text-amber-800 bg-amber-50 dark:text-amber-200 dark:bg-amber-950/60',
  handoff: 'text-indigo-700 bg-indigo-50 dark:text-indigo-300 dark:bg-indigo-950/60',
};
const skillText = computed(() => props.skills?.join(', ') ?? '');
const tagColor = computed(() => TAG_COLORS[props.message.type] ?? 'text-slate-600 bg-slate-100 dark:text-neutral-300 dark:bg-neutral-800');
const replyLabel = computed(() => props.replies === 0 ? 'Open thread'
  : `${props.replies} ${props.replies === 1 ? 'reply' : 'replies'}, open thread`);
</script>

<template>
  <article
    :data-chat-message="message.id"
    :aria-label="`${who.name}, ${fullTime}`"
    class="chat-post relative flex gap-3 px-4 py-3"
    :class="[reply ? 'chat-post-reply pl-14' : '', highlighted ? 'chat-post-highlight' : '', line ? `chat-line-${line}` : '']"
  >
    <span
      class="chat-avatar relative z-[1] shrink-0 flex items-center justify-center rounded-full text-white font-semibold select-none"
      :class="[who.color, reply ? 'w-8 h-8 text-xs' : 'w-10 h-10 text-sm']"
      :title="message.author.id"
      aria-hidden="true"
    >
      <Wrench v-if="who.kind === 'tool'" class="w-4 h-4" />
      <template v-else>{{ who.initials }}</template>
    </span>
    <div class="flex-1 min-w-0">
      <p class="flex flex-wrap items-baseline gap-x-1.5 text-[13px] leading-5">
        <span class="font-semibold text-slate-900 dark:text-neutral-100 truncate max-w-[12rem]" :title="message.author.id">{{ who.name }}</span>
        <span v-if="who.handle" class="text-slate-500 dark:text-neutral-400">@{{ who.handle }}</span>
        <!-- Posts from another member of a shared goal say so, whatever name they chose. -->
        <span v-if="who.from" class="chat-from rounded px-1 text-[11px] leading-[18px] text-slate-600 bg-slate-100 dark:text-neutral-300 dark:bg-neutral-800 truncate max-w-[11rem]" :title="message.member ? `Member ID: ${message.member.id}` : undefined">{{ who.from }}</span>
        <!-- Skills sit after the handle; on phones they get their own line below. -->
        <template v-if="skillText">
          <span class="hidden sm:inline text-slate-400 dark:text-neutral-500" aria-hidden="true">·</span>
          <span class="chat-skills hidden sm:inline min-w-0 max-w-[9rem] truncate text-xs text-slate-500 dark:text-neutral-400" :title="`Skills: ${skillText}`"><span class="sr-only">Skills: </span>{{ skillText }}</span>
        </template>
        <span class="text-slate-400 dark:text-neutral-500" aria-hidden="true">·</span>
        <time :datetime="message.createdAt" :title="fullTime" class="text-slate-500 dark:text-neutral-400">{{ relativeTime(message.createdAt, now) }}</time>
        <span class="chat-tag ml-auto rounded-full px-2 text-[11px] font-medium leading-[18px]" :class="tagColor">#{{ message.type }}</span>
      </p>
      <p v-if="skillText" class="chat-skills-line sm:hidden text-xs text-slate-500 dark:text-neutral-400 truncate" :title="`Skills: ${skillText}`"><span class="sr-only">Skills: </span>{{ skillText }}</p>
      <p v-if="taskTitle" class="chat-task text-xs text-slate-500 dark:text-neutral-400 truncate" :title="taskTitle">in {{ taskTitle }}</p>
      <p v-if="parentName" class="text-xs text-slate-500 dark:text-neutral-400">
        <button
          type="button"
          class="chat-replying rounded hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
          title="Open thread"
          @click="$emit('openParent')"
        >Replying to <span class="text-indigo-600 dark:text-indigo-300">@{{ parentName }}</span></button>
      </p>
      <!-- eslint-disable-next-line vue/no-v-html -- sanitized by renderMarkdown; mentions are added as text nodes. -->
      <div v-if="html !== null" class="chat-body attachment-markdown" v-html="html" />
      <div v-else class="chat-body whitespace-pre-wrap">{{ message.body }}</div>
      <slot />
      <div class="mt-1.5 -ml-2 flex">
        <button
          type="button"
          class="chat-replies inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs text-slate-500 dark:text-neutral-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:text-indigo-300 dark:hover:bg-indigo-950/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
          :aria-label="replyLabel"
          :title="replyLabel"
          @click="$emit('openReplies')"
        >
          <MessageCircle class="w-3.5 h-3.5" aria-hidden="true" />
          <span v-if="replies">{{ replies }}</span>
        </button>
      </div>
    </div>
  </article>
</template>
