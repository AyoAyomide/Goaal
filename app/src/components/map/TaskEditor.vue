<!--
  The open dropdown of a card: the task's editor (title + bullet sentences and checkboxes +
  attachments). Typing saves through the store without re-rendering the fields (v-field-value),
  so the caret stays put; structural changes (Enter, Backspace, add, remove) move the caret to
  the index the store returns, as the legacy bindTaskEditor did.
-->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Copy, List, ListChecks, CheckCheck, X } from '@lucide/vue';
import {
    addNoteItem, closeNodeDetails, copyNodeDetails, findNode, noteItems, removeNoteItem,
    setAllNoteItemsDone, setNodeTitle, setNoteItemDone, setNoteItemText, splitNoteItem, toggleNoteItemType,
} from '../../app/store.ts';
import type { NoteItem } from '../../app/model.ts';
import AttachmentList from '../attachments/AttachmentList.vue';
import { autosizeField, vFieldValue } from './field-value.ts';

const props = defineProps<{ nodeId: string }>();

type Caret = 'start' | 'end' | 'all';
type FieldTarget = number | 'title';

const panel = ref<HTMLElement | null>(null);
const node = computed(() => findNode(props.nodeId)?.node ?? null);
const items = computed<NoteItem[]>(() => noteItems(props.nodeId));
const checks = computed(() => items.value.filter(item => item.type === 'check'));
const allChecked = computed(() => checks.value.length > 0 && checks.value.every(item => item.done));

const smallButton = 'px-2 py-0.5 rounded-md text-[11px] font-semibold border border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-neutral-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:border-indigo-300 dark:hover:border-indigo-500 transition-colors inline-flex items-center gap-1';

function fieldFor(target: FieldTarget): HTMLTextAreaElement | null {
    const selector = target === 'title' ? '[data-node-title-input]' : `[data-item-text="${target}"]`;
    return panel.value?.querySelector<HTMLTextAreaElement>(selector) ?? null;
}

function placeCaret(field: HTMLTextAreaElement, caret: Caret): void {
    field.focus();
    if (caret === 'all') {
        field.select();
        return;
    }
    const position = caret === 'start' ? 0 : field.value.length;
    field.setSelectionRange(position, position);
}

// Focus a field after the store change has been rendered.
async function focusField(target: FieldTarget | null | undefined, caret: Caret = 'end'): Promise<void> {
    if (target === null || target === undefined || target === -1) return;
    await nextTick();
    const field = fieldFor(target);
    if (field) placeCaret(field, caret);
}

// Put the single-line value the store reports back into the field, keeping the caret.
function showValue(field: HTMLTextAreaElement, shown: string): void {
    if (shown !== field.value) {
        const position = Math.min(field.selectionStart, shown.length);
        field.value = shown;
        field.setSelectionRange(position, position);
    }
    autosizeField(field);
}

function isComposing(e: KeyboardEvent): boolean {
    return e.isComposing;
}

// --- Title -----------------------------------------------------------------

function onTitleInput(e: Event): void {
    const field = e.target as HTMLTextAreaElement;
    showValue(field, setNodeTitle(props.nodeId, field.value));
}

function onTitleBlur(e: FocusEvent): void {
    const field = e.target as HTMLTextAreaElement;
    if (field.value.trim() || !node.value) return;
    field.value = node.value.title;
    autosizeField(field);
}

function onTitleKeydown(e: KeyboardEvent): void {
    const field = e.target as HTMLTextAreaElement;
    if (e.key === 'Escape') {
        e.stopPropagation();
        field.blur();
    } else if (e.key === 'Enter' && !isComposing(e)) {
        // Enter moves on to the list, starting it with a bullet if it is empty.
        e.preventDefault();
        if (!items.value.length) void focusField(addNoteItem(props.nodeId, 'bullet'));
        else void focusField(0, 'end');
    }
}

// --- Items -----------------------------------------------------------------

function onItemInput(index: number, e: Event): void {
    const field = e.target as HTMLTextAreaElement;
    showValue(field, setNoteItemText(props.nodeId, index, field.value));
}

function onItemKeydown(index: number, e: KeyboardEvent): void {
    const field = e.target as HTMLTextAreaElement;
    const atStart = field.selectionStart === 0 && field.selectionEnd === 0;
    const atEnd = field.selectionStart === field.value.length;
    if (e.key === 'Escape') {
        e.stopPropagation();
        field.blur();
    } else if (e.key === 'Enter' && !isComposing(e)) {
        // Enter starts a new item of the same kind, carrying any text after the caret.
        e.preventDefault();
        const before = field.value.slice(0, field.selectionStart);
        const after = field.value.slice(field.selectionEnd);
        void focusField(splitNoteItem(props.nodeId, index, before, after), 'start');
    } else if (e.key === 'Backspace' && atStart && !field.value) {
        // Backspace in an empty item removes it.
        e.preventDefault();
        void focusField(removeNoteItem(props.nodeId, index), 'end');
    } else if (e.key === 'ArrowUp' && atStart) {
        e.preventDefault();
        const target = fieldFor(index > 0 ? index - 1 : 'title');
        if (target) placeCaret(target, 'end');
    } else if (e.key === 'ArrowDown' && atEnd) {
        const next = fieldFor(index + 1);
        if (next) {
            e.preventDefault();
            placeCaret(next, 'start');
        }
    }
}

function onItemCheck(index: number, e: Event): void {
    setNoteItemDone(props.nodeId, index, (e.target as HTMLInputElement).checked);
}

function addItem(type: NoteItem['type']): void {
    void focusField(addNoteItem(props.nodeId, type), 'end');
}

function removeItem(index: number): void {
    removeNoteItem(props.nodeId, index);
}

// Exposed so the card can select the title of a freshly added task.
defineExpose({ focusField });
</script>

<template>
  <div
    v-if="node"
    ref="panel"
    :data-node-details="nodeId"
    class="task-editor absolute left-1/2 -translate-x-1/2 top-full mt-2 w-[320px] max-h-[70vh] overflow-y-auto z-40 rounded-xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-lg p-3 cursor-auto select-text"
    @click.stop
  >
    <textarea
      v-field-value="node.title"
      :data-node-title-input="nodeId"
      rows="1"
      maxlength="10000"
      aria-label="Task title"
      class="block w-full resize-none overflow-hidden bg-transparent text-sm font-semibold leading-snug text-slate-900 dark:text-neutral-100 rounded-md px-1 -mx-1 py-0.5 border border-transparent hover:border-slate-200 dark:hover:border-neutral-700 focus:border-indigo-400 dark:focus:border-indigo-500 focus:outline-none"
      @input="onTitleInput"
      @blur="onTitleBlur"
      @keydown="onTitleKeydown"
    />

    <div data-node-items class="mt-2 space-y-0.5 max-h-72 overflow-y-auto">
      <div
        v-for="(item, index) in items"
        :key="index"
        data-item-row
        class="group/item flex items-start gap-1.5 rounded-md px-1 -mx-1 hover:bg-slate-50 dark:hover:bg-neutral-800/60"
      >
        <input
          v-if="item.type === 'check'"
          type="checkbox"
          :data-item-check="index"
          :checked="item.done"
          class="mt-[3px] w-3.5 h-3.5 shrink-0 accent-indigo-500 cursor-pointer"
          :aria-label="`Tick item ${index + 1}`"
          @change="onItemCheck(index, $event)"
        >
        <span v-else class="mt-[7px] mx-[4px] w-1.5 h-1.5 shrink-0 rounded-full bg-slate-400 dark:bg-neutral-500" />
        <textarea
          v-field-value="item.text"
          :data-item-text="index"
          rows="1"
          :placeholder="item.type === 'check' ? 'To-do' : 'Write a sentence'"
          class="flex-1 min-w-0 resize-none overflow-hidden bg-transparent text-xs leading-5 focus:outline-none placeholder:text-slate-400"
          :class="item.type === 'check' && item.done ? 'line-through text-slate-400 dark:text-neutral-500' : 'text-slate-800 dark:text-neutral-100'"
          @input="onItemInput(index, $event)"
          @keydown="onItemKeydown(index, $event)"
        />
        <button
          type="button"
          :data-item-type="index"
          class="shrink-0 p-0.5 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 opacity-0 group-hover/item:opacity-100 focus:opacity-100"
          :title="item.type === 'check' ? 'Make it a bullet' : 'Make it a checkbox'"
          :aria-label="item.type === 'check' ? 'Make item a bullet' : 'Make item a checkbox'"
          @click="toggleNoteItemType(nodeId, index)"
        >
          <List v-if="item.type === 'check'" class="w-3 h-3" aria-hidden="true" />
          <ListChecks v-else class="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-item-remove="index"
          class="shrink-0 p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 opacity-0 group-hover/item:opacity-100 focus:opacity-100"
          title="Remove item"
          aria-label="Remove item"
          @click="removeItem(index)"
        >
          <X class="w-3 h-3" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <button type="button" data-item-add="bullet" :class="smallButton" @click="addItem('bullet')">
        <List class="w-3 h-3" aria-hidden="true" />Bullet
      </button>
      <button type="button" data-item-add="check" :class="smallButton" @click="addItem('check')">
        <ListChecks class="w-3 h-3" aria-hidden="true" />Checkbox
      </button>
      <button
        v-if="checks.length"
        type="button"
        data-item-check-all
        :class="smallButton"
        :title="allChecked ? 'Clear every checkbox' : 'Tick every checkbox'"
        :aria-label="allChecked ? 'Clear all checkboxes' : 'Tick all checkboxes'"
        @click="setAllNoteItemsDone(nodeId, !allChecked)"
      >
        <CheckCheck class="w-3 h-3" aria-hidden="true" />
      </button>
      <span class="flex-1" />
      <button type="button" :data-node-copy-details="nodeId" :class="smallButton" title="Copy all details" @click="copyNodeDetails(nodeId)">
        <Copy class="w-3 h-3" aria-hidden="true" />Copy
      </button>
      <button type="button" :data-node-details-close="nodeId" :class="smallButton" @click="closeNodeDetails(nodeId)">
        Close
      </button>
    </div>

    <AttachmentList :node-id="nodeId" />
  </div>
</template>
