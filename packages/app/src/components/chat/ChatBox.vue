<!--
  Where a person writes in the chat: a message to the whole goal, or, in an open thread, a comment under its post.
  Enter sends and Shift+Enter starts a new line. On a phone, Enter starts a new line, because there is no Shift+Enter.
  After "@" it suggests people and agents. What is typed stays in app/chat-write.ts when the chat closes.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { SendHorizontal } from '@lucide/vue';
import { draftOf, mentionsFor, saveDraft, sendPost } from '../../app/chat-write.ts';
import { loadPeople } from '../../app/people.ts';
import { t } from '../../i18n/index.ts';
import PersonAvatar from '../map/PersonAvatar.vue';

const props = defineProps<{
  goalId: string;
  // The post that a comment goes under.
  postId: string | null;
  // Whose post that is, in words.
  under?: string;
  maxLength: number;
}>();
const emit = defineEmits<{ sent: [] }>();

const id = useId();
const field = ref<HTMLTextAreaElement | null>(null);
const text = computed({ get: () => draftOf(props.goalId, props.postId), set: value => saveDraft(props.goalId, props.postId, value) });
const tooMany = computed(() => Math.max(0, text.value.trim().length - props.maxLength));
const maySend = computed(() => Boolean(text.value.trim()) && !tooMany.value);
const isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

function fit(): void {
  const el = field.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}
onMounted(fit);
watch([text, () => props.postId], () => nextTick(fit));

// The name that is being typed after "@", and where it starts.
const typing = ref<{ from: number; name: string } | null>(null);
const chosen = ref(0);
const mentions = computed(() => typing.value ? mentionsFor(props.goalId, typing.value.name) : []);
let asked = '';
function look(): void {
  const el = field.value;
  const before = el && el.selectionStart === el.selectionEnd ? el.value.slice(0, el.selectionStart) : '';
  const found = /(?:^|[^\p{L}\p{N}._@-])@([^\s@]{0,40})$/u.exec(before);
  if (found?.[1] !== typing.value?.name) chosen.value = 0;
  typing.value = found ? { from: before.length - found[1].length, name: found[1] } : null;
  if (found && asked !== props.goalId) { asked = props.goalId; void loadPeople(props.goalId); }
}
function closeNames(): void { typing.value = null; }
watch(() => [props.goalId, props.postId], closeNames);

async function pick(index: number): Promise<void> {
  const mention = mentions.value[index];
  if (!mention || !typing.value) return;
  const { from, name } = typing.value;
  const after = text.value.slice(from + name.length);
  text.value = `${text.value.slice(0, from)}${mention.text}${/^\s/.test(after) ? '' : ' '}${after}`;
  closeNames();
  await nextTick();
  const at = from + mention.text.length + 1;
  field.value?.focus();
  field.value?.setSelectionRange(at, at);
}

function send(): void {
  if (!maySend.value) return;
  sendPost(props.goalId, props.postId, text.value.trim());
  text.value = '';
  closeNames();
  field.value?.focus();
  emit('sent');
}

function onKeydown(event: KeyboardEvent): void {
  // Enter also ends a word in Japanese, Chinese and Korean.
  if (event.isComposing || event.keyCode === 229) return;
  const count = mentions.value.length;
  if (count) {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) { event.preventDefault(); chosen.value = (chosen.value + step + count) % count; return; }
    if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) { event.preventDefault(); void pick(chosen.value); return; }
    // Only the names close, not the chat.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeNames(); return; }
  }
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || (isTouch && !event.metaKey && !event.ctrlKey)) return;
  event.preventDefault();
  send();
}

defineExpose({ focus: () => field.value?.focus({ preventScroll: true }) });
</script>

<template>
  <form class="chat-box relative px-3 py-2.5 border-t border-line" @submit.prevent="send">
    <ul
      v-if="mentions.length"
      :id="`${id}-names`"
      role="listbox"
      :aria-label="t('chat.names')"
      class="chat-names absolute inset-x-3 bottom-full mb-1 py-1 rounded-xl border border-line bg-card shadow-lg"
    >
      <!-- mousedown.prevent keeps the text field focused. -->
      <li
        v-for="(mention, index) in mentions"
        :id="`${id}-name-${index}`"
        :key="mention.ref"
        role="option"
        :aria-selected="index === chosen"
        class="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer"
        :class="index === chosen ? 'bg-subtle' : ''"
        @mousedown.prevent
        @mousemove="chosen = index"
        @click="pick(index)"
      >
        <PersonAvatar :person="mention.ref" />
        <span class="truncate">{{ mention.label }}</span>
      </li>
    </ul>
    <label :for="id" class="chat-under block mb-1 text-xs text-muted truncate" :class="under ? '' : 'sr-only'">{{ under || t('chat.writeLabel') }}</label>
    <div class="flex items-end gap-2">
      <textarea
        :id="id"
        ref="field"
        v-model="text"
        rows="1"
        class="chat-field flex-1 min-w-0 resize-none rounded-xl border border-line bg-card px-3 py-2 text-base sm:text-sm leading-5 text-ink placeholder:text-muted focus:border-emerald-500 focus:outline-none"
        :placeholder="t(postId ? 'chat.writeComment' : 'chat.write')"
        :enterkeyhint="isTouch ? 'enter' : 'send'"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-controls="mentions.length ? `${id}-names` : undefined"
        :aria-activedescendant="mentions.length ? `${id}-name-${chosen}` : undefined"
        :aria-invalid="tooMany ? true : undefined"
        :aria-describedby="tooMany ? `${id}-long` : undefined"
        @input="look"
        @click="look"
        @keyup.left="look"
        @keyup.right="look"
        @blur="closeNames"
        @keydown="onKeydown"
      />
      <button
        type="submit"
        class="chat-send shrink-0 inline-flex items-center justify-center w-9 h-9 rounded-full bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:hover:bg-emerald-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
        :disabled="!maySend"
        :aria-label="t('chat.send')"
        :title="t('chat.send')"
      >
        <SendHorizontal class="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" />
      </button>
    </div>
    <p v-if="tooMany" :id="`${id}-long`" role="status" class="mt-1 text-xs text-red-700 dark:text-red-300">{{ t('chat.tooLong', { count: tooMany }) }}</p>
  </form>
</template>

<style>
.chat-field { max-height: 9rem; overflow-y: auto; }
</style>
