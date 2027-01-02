<!--
  The open dropdown of a card: the task's title, then a Notes, a Rules and an Attachments tab. Notes are plain
  text or Markdown, shown rendered like a README; clicking them opens the text to edit. Anything
  Markdown can say needs no change here. Task links ([text](#gl_kfm12), see task-links.ts) reveal the
  linked task when clicked; "Linked from" lists the tasks whose notes link here. Typing saves through the store without re-rendering the
  fields (v-field-value), so the caret stays put. The bottom corners resize the card.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { Check, Copy, Eye, Link, Pencil, Undo2 } from '@lucide/vue';
import { activeTab, copyNodeDetails, findNode, findTabOf, panBy, revealNode, sendBack, sendToReview, setNodeTitle, setNoteCheck, setNotes, showToast, state } from '../../app/store.ts';
import { findBacklinks, resolveTaskLink } from '../../../../server/src/shared/task-links.ts';
import type { LinkedTask } from '../../../../server/src/shared/task-links.ts';
import { canEdit } from '../../app/access.ts';
import { TOP_OFFSET } from '../../app/model.ts';
import { cardSize, resetCardSize, saveCardSizes, setCardSize } from '../../app/card-sizes.ts';
import { MAX_NOTES_LENGTH } from '../../../../server/src/shared/task-notes.ts';
import TaskPeople from './TaskPeople.vue';
import TaskPlaybooks from './TaskPlaybooks.vue';
import TaskRules from './TaskRules.vue';
import { attachedPlaybooks, isInsideAttachedPlaybook, isPlaybookTab } from '../../../../server/src/shared/playbooks.ts';
import { rulesFor } from '../../../../server/src/shared/task-rules.ts';
import { usesReview } from '../../../../server/src/shared/task-state.ts';
import AttachmentList from '../attachments/AttachmentList.vue';
import { autosizeField, vFieldValue } from './field-value.ts';
// Notes, attachment and Markdown styles load with this lazy chunk, not with the first page.
import '../../styles/attachments.css';

const props = defineProps<{ nodeId: string }>();

const panel = ref<HTMLElement | null>(null);
const notesField = ref<HTMLTextAreaElement | null>(null);
const node = computed(() => findNode(props.nodeId)?.node ?? null);
// The one Review button; none in a goal without the review step, or on a completed task.
const reviewAction = computed(() => {
    if (!canEdit.value || !usesReview(findTabOf(props.nodeId)?.tree) || node.value?._state === 'complete') return null;
    return node.value?._state === 'review'
        ? { label: 'Send back', title: 'Send back. Say what to change in the notes', icon: Undo2, run: () => void sendBack(props.nodeId) }
        : { label: 'Send to review', title: 'Send to review', icon: Eye, run: () => sendToReview(props.nodeId) };
});
const notes = computed(() => node.value?.notes ?? '');

const smallButton = 'h-6 px-2 rounded-md text-[11px] font-medium text-muted hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-subtle transition-colors inline-flex items-center gap-1';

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

// --- Tabs ------------------------------------------------------------------

type TabId = 'notes' | 'rules' | 'attachments' | 'playbooks';
const ALL_TABS: { id: TabId; label: string }[] = [
    { id: 'notes', label: 'Notes' },
    { id: 'rules', label: 'Rules' },
    { id: 'attachments', label: 'Attachments' },
    { id: 'playbooks', label: 'Playbooks' },
];
const isInsidePlaybook = computed(() => {
    const ownerTab = findTabOf(props.nodeId);
    return isPlaybookTab(ownerTab) || (ownerTab ? isInsideAttachedPlaybook(ownerTab.tree, props.nodeId) : false);
});
const TABS = computed(() => isInsidePlaybook.value ? ALL_TABS.filter(item => item.id !== 'playbooks') : ALL_TABS);
const tab = ref<TabId>('notes');
const editing = ref(false);
// The number beside a tab's name. Rules of the tasks above count here too.
const counts = computed(() => {
    const root = findTabOf(props.nodeId)?.tree;
    return {
        notes: 0,
        rules: root ? rulesFor(root, props.nodeId).length : 0,
        playbooks: attachedPlaybooks(node.value).length,
        attachments: node.value?.attachments?.length ?? 0,
    };
});

function showTab(id: TabId): void {
    tab.value = id;
    editing.value = false;
}

function onTabKeydown(e: KeyboardEvent): void {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const list = TABS.value;
    const index = list.findIndex(item => item.id === tab.value);
    const next = list[(index + step + list.length) % list.length].id;
    showTab(next);
    panel.value?.querySelector<HTMLElement>(`[data-task-tab="${next}"]`)?.focus();
}

// The card's paperclip, and files dragged over the window, open the attachments.
watch(() => state.ui.attachRequestNodeId === props.nodeId, requested => {
    if (requested) showTab('attachments');
}, { immediate: true });

function onFileDrag(e: DragEvent): void {
    if (!e.dataTransfer?.types.includes('Files')) return;
    // Also keeps the browser from opening a file dropped beside the list.
    e.preventDefault();
    if (canEdit.value && tab.value !== 'attachments') showTab('attachments');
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
        // Enter moves on to the notes.
        e.preventDefault();
        if (canEdit.value) void editNotes();
    }
}

// --- Notes -----------------------------------------------------------------

// Empty notes have nothing to show, so their field is open from the start.
const showField = computed(() => canEdit.value && (editing.value || !notes.value.trim()));

// The renderer is loaded on demand; until then the notes show as plain text.
const renderNotes = shallowRef<((notes: string, resolve?: (target: string) => LinkedTask | null) => string) | null>(null);
import('../../app/rich-text.ts').then(module => { renderNotes.value = module.renderNotes; }, () => { /* plain text stays */ });
// Titles come from this workspace only, and update when a linked task is renamed.
const resolveLink = (target: string): LinkedTask | null => resolveTaskLink(state.workspace, target, state.workspace.tabs.find(tab => tab.id === state.workspace.activeTabId)?.tree.id);
const html = computed(() => (showField.value ? null : renderNotes.value?.(notes.value, resolveLink) ?? null));
const backlinks = computed(() => findBacklinks(state.workspace, props.nodeId));

function showLinkedTask(nodeId: string): void {
    if (!revealNode(nodeId)) showToast('That task no longer exists');
}

async function editNotes(): Promise<void> {
    tab.value = 'notes';
    editing.value = true;
    await nextTick();
    const field = notesField.value;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
}

function onNotesInput(e: Event): void {
    const field = e.target as HTMLTextAreaElement;
    setNotes(props.nodeId, field.value);
    autosizeField(field);
}

function onNotesBlur(e: FocusEvent): void {
    // Switching to another window keeps the field open.
    if (document.activeElement !== e.target) editing.value = false;
}

function onNotesKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.stopPropagation();
    notesField.value?.blur();
}

function onPreviewClick(e: MouseEvent): void {
    const link = (e.target as Element).closest<HTMLElement>('[data-task-link]');
    if (link) {
        if (link.dataset.taskNode) showLinkedTask(link.dataset.taskNode);
        return;
    }
    if ((e.target as Element).closest('a, input, button')) return;
    // Selecting text to copy is not a click to edit.
    if (window.getSelection()?.toString()) return;
    if (canEdit.value) void editNotes();
}

// The checkboxes are part of the rendered notes.
watch([html, canEdit], () => {
    panel.value?.querySelectorAll<HTMLInputElement>('[data-note-check]').forEach(box => { box.disabled = !canEdit.value; });
}, { flush: 'post' });

async function onPreviewChange(e: Event): Promise<void> {
    const box = e.target as HTMLInputElement;
    const item = Number(box.dataset.noteCheck);
    if (!item) return;
    setNoteCheck(props.nodeId, item, box.checked);
    // The preview was rendered again: keep the keyboard on the same checkbox.
    await nextTick();
    panel.value?.querySelector<HTMLInputElement>(`[data-note-check="${item}"]`)?.focus({ preventScroll: true });
}

// --- Size ------------------------------------------------------------------

// Both bottom corners resize, since the map's toolbar can cover one of them.
const SIDES = ['left', 'right'] as const;
const size = computed(() => cardSize(props.nodeId));
const sizeStyle = computed(() => (size.value ? { width: `${size.value.width}px`, height: `${size.value.height}px` } : undefined));
let drag: { x: number; y: number; direction: number; width: number; height: number } | null = null;

// offsetWidth and offsetHeight are map sizes, before the zoom.
function currentSize(): { width: number; height: number } {
    return { width: panel.value?.offsetWidth ?? 0, height: panel.value?.offsetHeight ?? 0 };
}

function onResizeStart(e: PointerEvent, side: 'left' | 'right'): void {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, direction: side === 'right' ? 1 : -1, ...currentSize() };
}

function onResizeMove(e: PointerEvent): void {
    if (!drag) return;
    const scale = activeTab.value.viewport.scale;
    // The panel is centered under its card, so it grows on both sides.
    setCardSize(props.nodeId, drag.width + 2 * drag.direction * (e.clientX - drag.x) / scale, drag.height + (e.clientY - drag.y) / scale);
}

function onResizeEnd(): void {
    if (!drag) return;
    drag = null;
    saveCardSizes();
}

function onResizeKeydown(e: KeyboardEvent): void {
    const change = { ArrowRight: [20, 0], ArrowLeft: [-20, 0], ArrowDown: [0, 20], ArrowUp: [0, -20] }[e.key];
    if (!change) return;
    e.preventDefault();
    const { width, height } = currentSize();
    setCardSize(props.nodeId, width + change[0], height + change[1]);
    saveCardSizes();
}

// Text wraps differently at another width, so its fields need another height.
let observer: ResizeObserver | null = null;
// A task opened past an edge of the screen moves the map, as far as its title stays visible.
function bringIntoView(): void {
    const box = panel.value?.getBoundingClientRect();
    if (!box) return;
    const controls = document.querySelector('[data-map-controls]')?.getBoundingClientRect();
    // One wider than the screen keeps its left side in view.
    const dx = Math.max(8 - box.left, Math.min(0, window.innerWidth - 8 - box.right));
    const floor = controls && box.right + dx > controls.left ? controls.top : window.innerHeight;
    const up = Math.max(0, Math.min(box.bottom - (floor - 16), box.top - (TOP_OFFSET + 16)));
    if (dx || up) panBy(Math.round(dx), -Math.ceil(up));
}

onMounted(() => {
    void nextTick(bringIntoView);
    let width = panel.value?.offsetWidth;
    observer = new ResizeObserver(() => {
        if (panel.value?.offsetWidth === width) return;
        width = panel.value?.offsetWidth;
        panel.value?.querySelectorAll('textarea').forEach(autosizeField);
    });
    if (panel.value) observer.observe(panel.value);
});
onBeforeUnmount(() => {
    observer?.disconnect();
    onResizeEnd();
});
</script>

<template>
  <div
    v-if="node"
    ref="panel"
    :data-node-details="nodeId"
    class="task-editor absolute left-1/2 -translate-x-1/2 top-full mt-2.5 z-40 flex flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-[0_18px_48px_-12px_rgba(15,23,42,0.18),0_4px_12px_-4px_rgba(15,23,42,0.08)] dark:shadow-[0_20px_50px_-12px_rgba(0,0,0,0.65)] cursor-auto select-text"
    :class="size ? '' : 'w-[360px] max-h-[70vh]'"
    :style="sizeStyle"
    @click.stop
    @dragenter="onFileDrag"
    @dragover="onFileDrag"
    @drop="onFileDrag"
  >
    <div class="flex-1 min-h-0 overflow-y-auto px-4 pt-3.5 pb-5 [scrollbar-width:thin] [scrollbar-color:#94a3b860_transparent]">
    <textarea
      v-field-value="node.title"
      :data-node-title-input="nodeId"
      rows="1"
      maxlength="10000"
      :readonly="!canEdit"
      aria-label="Task title"
      class="block w-full resize-none overflow-hidden bg-transparent text-[15px] font-semibold tracking-[-0.01em] leading-snug text-ink rounded-lg px-1.5 -mx-1.5 py-1 border border-transparent hover:bg-subtle focus:bg-card focus:border-emerald-500 focus:outline-none transition-colors"
      @input="onTitleInput"
      @blur="onTitleBlur"
      @keydown="onTitleKeydown"
    />

    <div class="sticky top-0 z-10 mt-1.5 mb-3 flex items-center gap-1 border-b border-line bg-card/95 backdrop-blur-sm">
      <div role="tablist" aria-label="Task sections" class="flex gap-2.5" @keydown="onTabKeydown">
        <button
          v-for="item in TABS"
          :id="`task-tab-${item.id}-${nodeId}`"
          :key="item.id"
          type="button"
          role="tab"
          :data-task-tab="item.id"
          :aria-selected="tab === item.id"
          :aria-controls="`task-panel-${item.id}-${nodeId}`"
          :tabindex="tab === item.id ? 0 : -1"
          class="-mb-px py-2 border-b-2 text-[12px] font-semibold whitespace-nowrap inline-flex items-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"
          :class="tab === item.id
            ? 'border-emerald-500 text-ink'
            : 'border-transparent text-muted hover:text-ink'"
          @click="showTab(item.id)"
        >{{ item.label }}<span v-if="counts[item.id]" class="ml-1 inline-flex items-center justify-center rounded-full bg-subtle px-1.5 py-0.5 text-[10px] font-mono leading-none text-muted">{{ counts[item.id] }}</span></button>
      </div>
      <div class="ml-auto flex items-center gap-0.5 pb-0.5">
        <!-- mousedown.prevent keeps the field from closing before the click. -->
        <button v-if="tab === 'notes' && showField && notes.trim()" type="button" class="h-6 px-2 rounded-md text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors inline-flex items-center gap-1" title="Show the notes" @mousedown.prevent @click="editing = false">
          <Check class="w-3 h-3" aria-hidden="true" />Done
        </button>
        <button v-else-if="tab === 'notes' && !showField && canEdit" type="button" :class="smallButton" title="Edit the notes" @click="editNotes()">
          <Pencil class="w-3 h-3" aria-hidden="true" />Edit
        </button>
        <button v-if="reviewAction" type="button" data-node-review class="h-6 w-6 rounded-md text-muted hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-subtle transition-colors inline-flex items-center justify-center" :title="reviewAction.title" :aria-label="reviewAction.label" @click="reviewAction.run()">
          <component :is="reviewAction.icon" class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <TaskPeople :node-id="nodeId" />
        <button type="button" :data-node-copy-details="nodeId" class="h-6 w-6 rounded-md text-muted hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-subtle transition-colors inline-flex items-center justify-center" title="Copy all details" aria-label="Copy" @click="copyNodeDetails(nodeId)">
          <Copy class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="tab === 'notes'" :id="`task-panel-notes-${nodeId}`" role="tabpanel" :aria-labelledby="`task-tab-notes-${nodeId}`">
      <textarea
        v-if="showField"
        ref="notesField"
        v-field-value:multiline="notes"
        data-notes-input
        rows="4"
        :maxlength="MAX_NOTES_LENGTH"
        aria-label="Notes"
        placeholder="Add notes, details, or a checklist (- [ ] step)…"
        class="block w-full resize-none overflow-hidden bg-subtle text-[13px] leading-[1.65] text-ink rounded-lg px-2.5 py-2 border border-line focus:bg-card focus:border-emerald-500 focus:outline-none placeholder:text-muted transition-colors"
        @focus="editing = true"
        @input="onNotesInput"
        @blur="onNotesBlur"
        @keydown="onNotesKeydown"
      />
      <!-- eslint-disable-next-line vue/no-v-html -- renderNotes output is sanitized by DOMPurify. -->
      <div v-else-if="html !== null" data-notes-preview class="attachment-preview attachment-markdown task-notes" :title="canEdit ? 'Click to edit' : undefined" @click="onPreviewClick" @change="onPreviewChange" v-html="html" />
      <div v-else data-notes-preview class="task-notes whitespace-pre-wrap" @click="onPreviewClick">{{ notes }}</div>
      <div v-if="backlinks.length" data-backlinks class="mt-4 pt-3 border-t border-line">
        <div class="mb-1.5 text-[11px] font-semibold text-muted">Linked from</div>
        <ul class="space-y-0.5">
          <li v-for="item in backlinks" :key="item.nodeId">
            <button
              type="button"
              :data-backlink="item.nodeId"
              class="w-full text-left rounded-md px-1.5 -mx-1.5 py-1 flex items-center gap-1.5 text-[12px] hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500 transition-colors"
              :title="`Show ${item.title}`"
              @click="showLinkedTask(item.nodeId)"
            >
              <Link class="w-3 h-3 shrink-0 text-muted" aria-hidden="true" />
              <span class="min-w-0 truncate font-medium text-ink">{{ item.title }}</span>
              <span class="ml-auto shrink-0 max-w-[45%] truncate text-[11px] text-muted">{{ item.goal }}</span>
            </button>
          </li>
        </ul>
      </div>
    </div>
    <div v-if="tab === 'rules'" :id="`task-panel-rules-${nodeId}`" role="tabpanel" :aria-labelledby="`task-tab-rules-${nodeId}`">
      <TaskRules :node-id="nodeId" />
    </div>
    <div v-if="tab === 'playbooks'" :id="`task-panel-playbooks-${nodeId}`" role="tabpanel" :aria-labelledby="`task-tab-playbooks-${nodeId}`">
      <TaskPlaybooks :node-id="nodeId" />
    </div>
    <!-- Kept in place while hidden, so the card's paperclip can open its file picker. -->
    <div v-show="tab === 'attachments'" :id="`task-panel-attachments-${nodeId}`" role="tabpanel" :aria-labelledby="`task-tab-attachments-${nodeId}`">
      <AttachmentList :node-id="nodeId" />
    </div>
    </div>
    <button
      v-for="side in SIDES"
      :key="side"
      type="button"
      :data-node-resize="side"
      :tabindex="side === 'right' ? 0 : -1"
      :class="side === 'right' ? 'right-0 cursor-nwse-resize rounded-br-2xl' : 'left-0 cursor-nesw-resize rounded-bl-2xl -scale-x-100'"
      class="absolute bottom-0 w-5 h-5 flex items-end justify-end p-1.5 touch-none text-muted/60 hover:text-emerald-500 dark:hover:text-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500 transition-colors"
      title="Drag to resize, double-click to fit"
      aria-label="Resize card (arrow keys)"
      @pointerdown="onResizeStart($event, side)"
      @pointermove="onResizeMove"
      @pointerup="onResizeEnd"
      @pointercancel="onResizeEnd"
      @dblclick="resetCardSize(nodeId)"
      @keydown="onResizeKeydown"
    >
      <svg viewBox="0 0 8 8" class="w-2 h-2" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M7 1 1 7M7 4.5 4.5 7" /></svg>
    </button>
  </div>
</template>
