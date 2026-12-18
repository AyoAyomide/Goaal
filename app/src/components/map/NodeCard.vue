<!--
  One card of the goal map, positioned from activeLayout (legacy renderOrganogram per node).
  A click anywhere on the card (except its buttons and its editor) opens or closes the editor.
-->
<script setup lang="ts">
import { computed, nextTick } from 'vue';
import { CalendarClock, Check, Copy, ListChecks, Paperclip, Plus, Trash2 } from '@lucide/vue';
import {
    activeLayout, addChildTask, copyShortId, deleteNode, detailsLayer, isDetailsOpen, openDeadlineDialog,
    requestAttach, rootCountdown, toggleCollapsed, toggleNodeCompletion, toggleNodeDetails,
} from '../../app/store.ts';
import { NODE_HEIGHT, NODE_WIDTH, getDepthTheme } from '../../app/model.ts';
import { checklistStats } from '../../task-notes.ts';
import TaskEditor from './TaskEditor.vue';

const props = defineProps<{ nodeId: string }>();

const placed = computed(() => activeLayout.value.nodes.find(item => item.node.id === props.nodeId) ?? null);
const node = computed(() => placed.value?.node ?? null);
const depth = computed(() => placed.value?.depth ?? 0);
const isRoot = computed(() => depth.value === 0);
const theme = computed(() => getDepthTheme(depth.value));
const pct = computed(() => node.value?._progress ?? 0);
const shortId = computed(() => node.value?.shortId ?? '');
const childCount = computed(() => node.value?.children?.length ?? 0);
const checks = computed(() => checklistStats(node.value?.notes));
const fileCount = computed(() => node.value?.attachments?.length ?? 0);
const detailsOpen = computed(() => isDetailsOpen(props.nodeId));
const countdown = computed(() => (isRoot.value ? rootCountdown.value : null));

const cardStyle = computed(() => {
    const item = placed.value;
    return {
        transform: `translate3d(${item?.x ?? 0}px, ${item?.y ?? 0}px, 0)`,
        width: `${NODE_WIDTH}px`,
        minHeight: `${NODE_HEIGHT}px`,
        // The most recently opened editor sits on top of the others.
        zIndex: detailsOpen.value ? String(detailsLayer(props.nodeId)) : undefined,
    };
});

const iconButton = 'p-1 rounded-lg bg-slate-50 dark:bg-neutral-800 border border-slate-200/80 dark:border-neutral-700/80 transition-colors';

function onCardClick(e: MouseEvent): void {
    const target = e.target as Element | null;
    if (target?.closest('button, input, textarea, [data-node-details]')) return;
    e.stopPropagation();
    toggleNodeDetails(props.nodeId);
}

async function addChild(): Promise<void> {
    const childId = addChildTask(props.nodeId);
    if (!childId) return;
    // The new task's editor opens: select its title so typing replaces 'New Action Item'.
    await nextTick();
    const field = document.querySelector<HTMLTextAreaElement>(`[data-node-details="${CSS.escape(childId)}"] [data-node-title-input]`);
    if (field) {
        field.focus();
        field.select();
    }
}
</script>

<template>
  <div
    v-if="node"
    :data-node-card="node.id"
    :style="cardStyle"
    class="node-card pointer-events-auto cursor-pointer absolute top-0 left-0 bg-white/95 dark:bg-neutral-900/95 backdrop-blur-sm rounded-2xl border shadow-sm hover:shadow-md transition-shadow p-3 flex flex-col justify-between gap-2"
    :class="theme.border"
    @click="onCardClick"
  >
    <div class="flex items-center justify-between gap-1.5">
      <span class="text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-md" :class="theme.badge">{{ theme.label }}</span>
      <div class="flex items-center gap-1">
        <button
          v-if="isRoot"
          type="button"
          :data-node-deadline="node.id"
          :class="iconButton"
          class="hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-500 dark:text-neutral-400 hover:text-indigo-600 dark:hover:text-indigo-300"
          title="Set or edit goal deadline"
          aria-label="Set or edit goal deadline"
          @click.stop="openDeadlineDialog()"
        >
          <CalendarClock class="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-node-toggle="node.id"
          class="p-1 rounded-lg border transition-colors"
          :class="pct === 100
            ? 'bg-indigo-500 border-indigo-500 text-white'
            : 'bg-white dark:bg-neutral-900 border-slate-200 dark:border-neutral-700 text-slate-400 hover:border-indigo-400 dark:hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-300'"
          :title="pct === 100 ? 'Mark incomplete' : 'Mark complete'"
          :aria-label="pct === 100 ? 'Mark incomplete' : 'Mark complete'"
          @click.stop="toggleNodeCompletion(node.id)"
        >
          <Check class="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-node-add="node.id"
          :class="iconButton"
          class="hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-600 dark:text-neutral-300 hover:text-indigo-600 dark:hover:text-indigo-300"
          title="Add sub-task"
          aria-label="Add sub-task"
          @click.stop="addChild()"
        >
          <Plus class="w-3 h-3" aria-hidden="true" />
        </button>
        <button
          v-if="!isRoot"
          type="button"
          :data-node-delete="node.id"
          :class="iconButton"
          class="hover:bg-rose-50 dark:hover:bg-rose-950/80 text-slate-400 hover:text-rose-600 dark:hover:text-rose-300"
          title="Delete task"
          aria-label="Delete task"
          @click.stop="deleteNode(node.id)"
        >
          <Trash2 class="w-3 h-3" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      :data-node-title="node.id"
      class="text-xs font-semibold text-slate-800 dark:text-neutral-100 leading-snug line-clamp-2 cursor-pointer break-words"
      title="Click to open and edit"
    >{{ node.title }}</div>

    <TaskEditor v-if="detailsOpen" :node-id="node.id" />

    <button
      type="button"
      :data-node-attach="node.id"
      class="attachment-card-button inline-flex items-center self-start gap-[5px] text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 rounded-[5px] px-1 py-0.5 hover:bg-indigo-50 dark:hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
      :aria-label="`Attach files to ${shortId}`"
      title="Attach an image, script, or Markdown file"
      @click.stop="requestAttach(node.id)"
    >
      <Paperclip class="w-3 h-3" aria-hidden="true" />Attach files
    </button>

    <div
      v-if="isRoot"
      :data-node-countdown="node.id"
      class="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md border"
      :class="countdown ? countdown.badgeClass : 'hidden'"
    >{{ countdown ? countdown.label : '' }}</div>

    <div class="space-y-1">
      <div class="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-neutral-400">
        <button
          type="button"
          :data-copy-text="shortId"
          :data-copy-label="`${shortId} copied`"
          class="group min-w-0 inline-flex items-center gap-1 -ml-1 px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold text-slate-500 dark:text-neutral-400 bg-slate-100/80 dark:bg-neutral-800/80 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 transition-colors"
          :title="`Copy ${shortId}`"
          :aria-label="`Copy task ID ${shortId}`"
          @click.stop="copyShortId(node.id)"
        >
          <span class="truncate">{{ shortId }}</span>
          <Copy class="w-3 h-3 shrink-0 opacity-60 group-hover:opacity-100" aria-hidden="true" />
        </button>
        <span class="shrink-0 inline-flex items-center gap-2">
          <span v-if="fileCount" class="text-[10px]" title="Attached files">{{ fileCount }} file{{ fileCount === 1 ? '' : 's' }}</span>
          <span
            v-if="checks.total"
            :data-node-checks="node.id"
            class="inline-flex items-center gap-0.5 font-mono text-[10px]"
            :class="{ 'text-indigo-600 dark:text-indigo-400': checks.done === checks.total }"
            :title="`${checks.done} of ${checks.total} checkboxes ticked`"
          ><ListChecks class="w-3 h-3" aria-hidden="true" />{{ checks.done }}/{{ checks.total }}</span>
          <span class="font-mono font-semibold text-slate-700 dark:text-neutral-200">{{ pct }}%</span>
        </span>
      </div>
      <div class="w-full h-1.5 bg-slate-100 dark:bg-neutral-800 rounded-full overflow-hidden">
        <div class="h-full transition-all duration-200" :class="theme.bar" :style="{ width: `${pct}%` }" />
      </div>
    </div>

    <button
      v-if="childCount > 0"
      type="button"
      :data-node-collapse="node.id"
      class="mx-auto -mb-5 px-2.5 py-0.5 rounded-full bg-white dark:bg-neutral-900 border border-slate-200 dark:border-neutral-700 shadow-sm text-[10px] font-semibold text-slate-600 dark:text-neutral-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:border-indigo-300 dark:hover:border-indigo-500 transition-colors flex items-center gap-1"
      :aria-expanded="!node.collapsed"
      @click.stop="toggleCollapsed(node.id)"
    >
      <span>{{ node.collapsed ? `Expand (${childCount})` : 'Collapse' }}</span>
    </button>
  </div>
</template>
