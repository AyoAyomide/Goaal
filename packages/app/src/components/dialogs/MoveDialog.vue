<!--
  "Move task" (a click on the dot on top of a card): a combobox with a listbox of the tasks that state.ui.moveNodeId
  can go under, as the tree of its goal. Arrow keys move, Enter picks, Escape closes.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Search } from '@lucide/vue';
import { closeDialog, findNode, findTabOf, moveNode, state } from '../../app/store.ts';
import type { AppNode } from '../../app/model.ts';
import { isForSteps } from '../../../../server/src/shared/move-task.ts';
import { searchWords } from '../../../../server/src/shared/search.ts';
import { t } from '../../i18n/index.ts';

interface Place { id: string; title: string; shortId: string; depth: number; now: boolean }

const visible = computed(() => state.ui.dialog === 'move');
const query = ref('');
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);

const found = computed(() => visible.value ? findNode(state.ui.moveNodeId) : null);
const places = computed<Place[]>(() => {
    const task = found.value?.node;
    const goal = task && findTabOf(task.id);
    if (!goal) return [];
    const all: Place[] = [];
    const walk = (node: AppNode, depth: number): void => {
        // Not under itself, or under its own subtasks, and not between the steps of a playbook.
        if (node.id === task.id || isForSteps(goal.tree, task, node.id)) return;
        all.push({ id: node.id, title: node.title, shortId: node.shortId ?? '', depth, now: node.id === found.value?.parent?.id });
        for (const child of node.children ?? []) walk(child, depth + 1);
    };
    walk(goal.tree, 0);
    const words = searchWords(query.value);
    return words.length ? all.filter(place => words.every(word => `${place.title} ${place.shortId}`.toLowerCase().includes(word))) : all;
});
const activeId = computed(() => (places.value.length ? `move-option-${active.value}` : undefined));

watch(query, () => { active.value = 0; });
watch(active, index => {
    void nextTick(() => list.value?.querySelector(`#move-option-${index}`)?.scrollIntoView({ block: 'nearest' }));
});
watch(visible, open => {
    if (!open) return;
    query.value = '';
    active.value = 0;
}, { immediate: true });

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}

// Back to the button on the card, wherever the card is now.
function onHide(): void {
    document.querySelector<HTMLElement>(`[data-node-move="${CSS.escape(state.ui.moveNodeId ?? '')}"]`)?.focus({ preventScroll: true });
}

function pick(index: number): void {
    const place = places.value[index];
    const task = found.value?.node;
    if (!place || !task || place.now) return;
    closeDialog();
    moveNode(task.id, place.id);
}

function onKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const count = places.value.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (count) active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    } else if (event.key === 'Enter') {
        event.preventDefault();
        pick(active.value);
    }
}
</script>

<template>
  <Dialog
    id="move-dialog"
    aria-labelledby="move-dialog-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    position="top"
    class="w-[calc(100vw-2rem)] max-w-xl"
    :close-button-props="{ 'aria-label': t('move.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
    @show="input?.focus()"
    @after-hide="onHide"
  >
    <template #header>
      <div class="min-w-0">
        <h3 id="move-dialog-title" class="text-sm font-semibold text-ink">{{ t('move.title') }}</h3>
        <p class="text-[11px] text-muted truncate">{{ found?.node.title }}</p>
      </div>
    </template>
    <div class="flex items-center gap-2 border-b border-line px-1 pb-2">
      <Search class="w-4 h-4 shrink-0 text-muted" aria-hidden="true" />
      <input
        id="move-input"
        ref="input"
        v-model="query"
        type="text"
        autofocus
        role="combobox"
        :aria-label="t('move.label')"
        aria-autocomplete="list"
        aria-controls="move-places"
        :aria-expanded="places.length > 0"
        :aria-activedescendant="activeId"
        :placeholder="t('move.label')"
        autocomplete="off"
        spellcheck="false"
        class="flex-1 min-w-0 bg-transparent py-1.5 text-sm text-ink focus:outline-none"
        @keydown="onKeydown"
      >
    </div>
    <p v-if="!places.length" class="px-1 pt-2 text-[11px] text-muted" role="status">{{ t('search.noMatch') }}</p>
    <ul id="move-places" ref="list" role="listbox" :aria-label="t('move.label')" class="mt-1 max-h-[min(60vh,420px)] overflow-y-auto">
      <li
        v-for="(place, index) in places"
        :id="`move-option-${index}`"
        :key="place.id"
        role="option"
        :aria-selected="index === active"
        :aria-disabled="place.now"
        :data-move-place="place.id"
        class="flex items-center gap-2 rounded-xl py-2 pe-2.5"
        :class="[index === active ? 'bg-emerald-50 dark:bg-emerald-950/60' : '', place.now ? 'opacity-60' : 'cursor-pointer']"
        :style="{ paddingInlineStart: `${10 + (query.trim() ? 0 : Math.min(place.depth, 8) * 16)}px` }"
        @mousemove="active = index"
        @mousedown.prevent
        @click="pick(index)"
      >
        <span class="min-w-0 flex-1 truncate text-[13px] text-ink" :class="{ 'font-semibold': !place.depth }">{{ place.title }}</span>
        <span v-if="place.now" class="shrink-0 text-[11px] text-muted">{{ t('move.now') }}</span>
        <span class="shrink-0 uppercase font-mono text-[11px] font-semibold text-muted bg-subtle rounded-md px-1.5 py-0.5">{{ place.shortId }}</span>
      </li>
    </ul>
  </Dialog>
</template>
