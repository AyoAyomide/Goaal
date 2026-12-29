<!--
  Task search (Cmd/Ctrl+K or #btn-search): a combobox with a listbox of tasks from every goal.
  Arrow keys move, Enter picks, Escape closes. Picking a task calls revealNode(), which switches
  goal, expands its parents, pans the map to it and highlights it.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Check, Eye, Search } from '@lucide/vue';
import { revealNode, state } from '../../app/store.ts';
import type { AppNode } from '../../app/model.ts';
import { closeSearch, taskSearch } from '../../app/task-search.ts';
import { personLabel } from '../../../../server/src/shared/task-people.ts';
import { searchTasks } from '../../../../server/src/shared/search.ts';
import type { SearchResult } from '../../../../server/src/shared/search.ts';
import { usesReview } from '../../../../server/src/shared/task-state.ts';

const query = ref('');
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
let returnFocus: HTMLElement | null = null;
let picked = false;

const results = computed<SearchResult[]>(() =>
    searchTasks(state.workspace, query.value, { stateOf: node => (node as AppNode)._state ?? 'open' }));
const activeId = computed(() => (results.value.length ? `search-option-${active.value}` : undefined));
const status = computed(() => {
    if (!query.value.trim()) return 'Type words from a task, its ID, like gl_kfm12, or @ and a name to see who it is assigned to.' + (state.workspace.tabs.some(tab => usesReview(tab.tree)) ? ' Type is:review for tasks waiting for you.' : '');
    const count = results.value.length;
    return count ? `${count} task${count === 1 ? '' : 's'} found.` : 'No tasks match.';
});

watch(results, () => { active.value = 0; });
watch(active, index => {
    void nextTick(() => list.value?.querySelector(`#search-option-${index}`)?.scrollIntoView({ block: 'nearest' }));
});
// Immediate: App.vue may mount this dialog only when the search first opens.
watch(() => taskSearch.open, open => {
    if (!open) return;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    picked = false;
    query.value = '';
    active.value = 0;
}, { immediate: true });

function place(result: SearchResult): string {
    return [result.goal, ...result.path].join(' › ');
}

function onShow(): void {
    input.value?.focus();
}

function onVisible(value: boolean): void {
    if (!value) closeSearch();
}

function onHide(): void {
    // After a pick the map has moved to the task, so focus stays on the page.
    if (!picked && returnFocus?.isConnected) returnFocus.focus();
    returnFocus = null;
}

function pick(index: number): void {
    const result = results.value[index];
    if (!result) return;
    picked = true;
    closeSearch();
    revealNode(result.nodeId);
}

function onInputKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const count = results.value.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (count) active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    } else if (event.key === 'Enter') {
        event.preventDefault();
        pick(active.value);
    }
}

// Cmd/Ctrl+K while the search is open selects the words. App.vue opens the search.
function onKeydown(event: KeyboardEvent): void {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return;
    if (event.key.toLowerCase() !== 'k' || !taskSearch.open) return;
    event.preventDefault();
    input.value?.select();
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Dialog
    id="search-dialog"
    :visible="taskSearch.open"
    modal
    dismissable-mask
    :draggable="false"
    :show-header="false"
    position="top"
    aria-label="Search tasks"
    class="search-dialog w-[calc(100vw-2rem)] max-w-xl"
    @update:visible="onVisible"
    @show="onShow"
    @after-hide="onHide"
  >
    <div class="flex items-center gap-2 border-b border-slate-200 dark:border-neutral-700 px-1 pb-2">
      <Search class="w-4 h-4 shrink-0 text-slate-400 dark:text-neutral-500" aria-hidden="true" />
      <input
        id="search-input"
        ref="input"
        v-model="query"
        type="text"
        role="combobox"
        aria-label="Search tasks"
        aria-autocomplete="list"
        aria-controls="search-results"
        :aria-expanded="results.length > 0"
        :aria-activedescendant="activeId"
        placeholder="Search tasks by words or ID"
        autocomplete="off"
        spellcheck="false"
        class="flex-1 min-w-0 bg-transparent py-1.5 text-sm text-slate-800 dark:text-neutral-100 focus:outline-none"
        @keydown="onInputKeydown"
      >
      <kbd class="hidden sm:inline text-[10px] font-mono text-slate-400 dark:text-neutral-500 border border-slate-200 dark:border-neutral-700 rounded px-1.5 py-0.5">Esc</kbd>
    </div>

    <p id="search-status" class="px-1 pt-2 text-[11px] text-slate-500 dark:text-neutral-400" role="status" aria-live="polite">{{ status }}</p>

    <ul
      id="search-results"
      ref="list"
      role="listbox"
      aria-label="Tasks found"
      class="mt-1 max-h-[min(60vh,420px)] overflow-y-auto"
    >
      <li
        v-for="(result, index) in results"
        :id="`search-option-${index}`"
        :key="result.nodeId"
        role="option"
        :aria-selected="index === active"
        :data-search-result="result.nodeId"
        class="search-option flex items-start gap-2 rounded-xl px-2.5 py-2 cursor-pointer"
        :class="index === active ? 'bg-indigo-50 dark:bg-indigo-950/80' : ''"
        @mousemove="active = index"
        @mousedown.prevent
        @click="pick(index)"
      >
        <span class="min-w-0 flex-1">
          <span class="flex items-center gap-1.5">
            <Check v-if="result.completed" class="w-3.5 h-3.5 shrink-0 text-indigo-500" aria-label="Done" />
            <Eye v-else-if="result.state === 'review'" class="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="In review" />
            <span class="truncate text-[13px] font-semibold text-slate-800 dark:text-neutral-100">{{ result.title }}</span>
          </span>
          <span class="block truncate text-[11px] text-slate-500 dark:text-neutral-400">{{ place(result) }}<template v-if="result.assignee"> · {{ personLabel(result.assignee) }}</template></span>
          <span v-if="result.snippet" class="block truncate text-[11px] text-slate-400 dark:text-neutral-500">{{ result.snippet }}</span>
        </span>
        <span class="shrink-0 uppercase font-mono text-[11px] font-semibold text-slate-500 dark:text-neutral-400 bg-slate-100/80 dark:bg-neutral-800/80 rounded-md px-1.5 py-0.5">{{ result.shortId }}</span>
      </li>
    </ul>
  </Dialog>
</template>
