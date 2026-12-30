<!--
  One card of the goal map, positioned from activeLayout (legacy renderOrganogram per node).
  A click anywhere on the card (except its buttons and its editor) opens or closes the editor.
-->
<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick } from 'vue';
import { CalendarClock, Check, Copy, Eye, ListChecks, Paperclip, Plus, Trash2 } from '@lucide/vue';
import {
    activeLayout, addChildTask, copyShortId, deleteNode, detailsLayer, isDetailsOpen, openDeadlineDialog,
    requestAttach, rootCountdown, state, toggleCollapsed, toggleNodeCompletion, toggleNodeDetails,
} from '../../app/store.ts';
import { NODE_HEIGHT, NODE_WIDTH, getDepthTheme } from '../../app/model.ts';
import { me } from '../../app/people.ts';
import { brokenRules, workLabel } from '../../app/task-work.ts';
import { personLabel } from '../../../../server/src/shared/task-people.ts';
import PersonAvatar from './PersonAvatar.vue';
import { checklistStats } from '../../../../server/src/shared/task-notes.ts';

// The editor (with attachments) loads in its own chunk the first time a card opens.
const loadTaskEditor = () => import('./TaskEditor.vue');
const TaskEditor = defineAsyncComponent(loadTaskEditor);

const props = defineProps<{ nodeId: string }>();

const placed = computed(() => activeLayout.value.nodes.find(item => item.node.id === props.nodeId) ?? null);
const node = computed(() => placed.value?.node ?? null);
const depth = computed(() => placed.value?.depth ?? 0);
const isRoot = computed(() => depth.value === 0);
const theme = computed(() => getDepthTheme(depth.value));
const pct = computed(() => node.value?._progress ?? 0);
// Only in a goal whose review step is on: the check button then approves the task.
const inReview = computed(() => node.value?._state === 'review');
// What agents are doing with it while it is open; in Review, whether a rule was not followed.
const work = computed(() => node.value?._state === 'open' ? workLabel(props.nodeId) : node.value?._state === 'review' ? brokenRules(props.nodeId) : null);
const shortId = computed(() => node.value?.shortId ?? '');
// Names the task in button labels, so a screen reader can tell the cards apart.
const taskLabel = computed(() => shortId.value || 'this task');
const childCount = computed(() => node.value?.children?.length ?? 0);
const checks = computed(() => checklistStats(node.value?.notes));
// One face per card: who it is for, or else who worked on it last.
const person = computed(() => node.value?.assignee ?? [...node.value?.workers ?? []].sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0]?.id);
const personTitle = computed(() => person.value ? `${node.value?.assignee ? 'Assigned to' : 'Worked on by'} ${personLabel(person.value)}` : '');
const fileCount = computed(() => node.value?.attachments?.length ?? 0);
const detailsOpen = computed(() => isDetailsOpen(props.nodeId));
const countdown = computed(() => (isRoot.value ? rootCountdown.value : null));
// Briefly set by revealNode(), after a search pick.
const highlighted = computed(() => state.ui.highlightNodeId === props.nodeId);

// 3-state task colors: Pending = Grey, Being worked on / Review = Yellow/Gold, Completed = Green.
const visualState = computed<'done' | 'working' | 'pending'>(() => {
    if (pct.value === 100) return 'done';
    if (inReview.value || work.value?.kind === 'working' || pct.value > 0) return 'working';
    return 'pending';
});
const stateBorder = computed(() => {
    if (isRoot.value) return theme.value.border;
    if (visualState.value === 'done') return 'border-emerald-300 dark:border-emerald-500/50';
    if (visualState.value === 'working') return 'border-amber-300 dark:border-amber-500/50';
    return 'border-slate-200 dark:border-neutral-700';
});
const stateBadge = computed(() => {
    if (isRoot.value) return theme.value.badge;
    if (visualState.value === 'done') return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300';
    if (visualState.value === 'working') return 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300';
    return 'bg-slate-100 text-slate-600 dark:bg-neutral-800 dark:text-neutral-300';
});
const stateBar = computed(() => {
    if (visualState.value === 'done') return 'bg-emerald-500';
    if (visualState.value === 'working') return 'bg-amber-500';
    return 'bg-slate-400 dark:bg-neutral-500';
});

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

const iconButton = 'p-1 rounded-md text-slate-400 dark:text-neutral-500 transition-colors';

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
    // The first editor may still be loading, so wait a few frames for its field.
    await loadTaskEditor().catch(() => undefined);
    await nextTick();
    const selector = `[data-node-details="${CSS.escape(childId)}"] [data-node-title-input]`;
    let field = document.querySelector<HTMLTextAreaElement>(selector);
    for (let frame = 0; !field && frame < 30; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        field = document.querySelector<HTMLTextAreaElement>(selector);
    }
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
    :data-visual-state="visualState"
    :style="cardStyle"
    class="node-card pointer-events-auto cursor-pointer absolute top-0 left-0 bg-white/95 dark:bg-[#181B24]/95 backdrop-blur-sm rounded-2xl border shadow-[0_2px_10px_-2px_rgba(17,19,26,0.08),0_1px_2px_rgba(17,19,26,0.04)] hover:shadow-[0_10px_28px_-8px_rgba(17,19,26,0.14),0_2px_6px_-2px_rgba(17,19,26,0.06)] dark:shadow-[0_2px_12px_-2px_rgba(0,0,0,0.45)] transition-shadow p-3.5 flex flex-col justify-between gap-2.5"
    :class="[stateBorder, { 'node-card-highlight': highlighted }]"
    :data-highlighted="highlighted || undefined"
    @click="onCardClick"
  >
    <div class="flex items-center justify-between gap-1.5">
      <span class="text-[10px] font-mono font-semibold tracking-wider uppercase px-2 py-0.5 rounded-md" :class="stateBadge">{{ theme.label }}</span>
      <div class="flex items-center gap-0.5">
        <button
          v-if="isRoot"
          type="button"
          :data-node-deadline="node.id"
          :class="iconButton"
          class="hover:bg-[#F7F6F2] dark:hover:bg-[#202432] hover:text-[#4F46E5] dark:hover:text-[#818CF8]"
          title="Set or edit goal deadline"
          aria-label="Set or edit goal deadline"
          @click.stop="openDeadlineDialog()"
        >
          <CalendarClock class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-node-toggle="node.id"
          class="p-1 rounded-md transition-colors"
          :class="pct === 100
            ? 'bg-[#10B981] text-white hover:bg-[#059669]'
            : inReview
              ? 'bg-[#F59E0B] text-[#11131A] hover:bg-amber-500'
              : 'text-slate-400 dark:text-[#9AA1B2] hover:bg-indigo-50 dark:hover:bg-indigo-950/80 hover:text-[#4F46E5] dark:hover:text-[#818CF8]'"
          :title="pct === 100 ? 'Mark incomplete' : inReview ? 'In review. Click to complete' : 'Mark complete'"
          :data-node-state="node._state"
          :aria-label="pct === 100 ? `Mark ${taskLabel} incomplete` : inReview ? `${taskLabel} is in review. Mark complete` : `Mark ${taskLabel} complete`"
          @click.stop="toggleNodeCompletion(node.id, me(state.workspace.activeTabId))"
        >
          <Eye v-if="inReview" class="w-3.5 h-3.5" aria-hidden="true" />
          <Check v-else class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-node-add="node.id"
          :class="iconButton"
          class="hover:bg-slate-100 dark:hover:bg-neutral-800 hover:text-indigo-600 dark:hover:text-indigo-300"
          title="Add sub-task"
          :aria-label="`Add sub-task to ${taskLabel}`"
          @click.stop="addChild()"
        >
          <Plus class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          :data-node-attach="node.id"
          :class="iconButton"
          class="hover:bg-slate-100 dark:hover:bg-neutral-800 hover:text-indigo-600 dark:hover:text-indigo-300"
          title="Attach an image, script, or Markdown file"
          :aria-label="`Attach files to ${taskLabel}`"
          @click.stop="requestAttach(node.id)"
        >
          <Paperclip class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          v-if="!isRoot"
          type="button"
          :data-node-delete="node.id"
          :class="iconButton"
          class="hover:bg-rose-50 dark:hover:bg-rose-950/80 hover:text-rose-600 dark:hover:text-rose-300"
          title="Delete task"
          :aria-label="`Delete ${taskLabel}`"
          @click.stop="deleteNode(node.id)"
        >
          <Trash2 class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      :data-node-title="node.id"
      class="text-[12.5px] font-semibold tracking-[-0.01em] text-slate-800 dark:text-neutral-100 leading-[1.4] line-clamp-2 cursor-pointer break-words"
      title="Click to open and edit"
    >{{ node.title }}</div>

    <div v-if="work" :data-node-work="node.id" :title="work.title" class="flex items-center gap-1.5 text-[10.5px] font-medium text-slate-500 dark:text-neutral-400">
      <span
        class="w-1.5 h-1.5 rounded-full shrink-0"
        :class="work.kind === 'working' ? 'bg-emerald-500 motion-safe:animate-pulse' : work.kind === 'stuck' ? 'bg-amber-500' : 'bg-slate-300 dark:bg-neutral-600'"
        aria-hidden="true"
      />
      <span class="truncate">{{ work.text }}</span>
    </div>

    <TaskEditor v-if="detailsOpen" :node-id="node.id" />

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
          class="group min-w-0 inline-flex items-center gap-1 py-0.5 rounded text-[11px] font-medium tabular-nums text-slate-400 dark:text-neutral-500 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors"
          :title="`Copy ${shortId}`"
          :aria-label="`Copy task ID ${shortId}`"
          @click.stop="copyShortId(node.id)"
        >
          <span class="truncate uppercase">{{ shortId }}</span>
          <Copy class="w-3 h-3 shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" aria-hidden="true" />
        </button>
        <span class="shrink-0 inline-flex items-center gap-2">
          <span v-if="person" :data-node-person="node.id" role="img" :aria-label="personTitle" :title="personTitle" class="inline-flex"><PersonAvatar :person="person" /></span>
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
        <div class="h-full transition-all duration-200" :class="stateBar" :style="{ width: `${pct}%` }" />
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
