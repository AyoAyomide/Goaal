<!--
  The header's first row: the name of the open place, which opens the overview (PlaceOverview.vue), then the goals as a
  browser / VS Code style tab strip (#tabs-container). In a workspace with folders, the name of the folder of the open goal
  comes after the place, and the strip has only the goals of that folder.
  A right click or the menu key (Shift+F10) opens the menu of a goal, which also has its folder.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { Folder as FolderIcon, Layers, Plus, SquarePen, X } from '@lucide/vue';
import { canEdit } from '../../app/access.ts';
import { isOverviewShown, toggleOverview } from '../../app/overview.ts';
import { hasPlaces, openPlace, placeName, places } from '../../app/places.ts';
import {
    canCloseTabs, cancelRenameTab, closeTab, commitRenameTab, dropTab, goalGroups, moveTabBy, openDialog, selectTab, showOverview, startRenameTab, state,
} from '../../app/store.ts';
import { t } from '../../i18n/index.ts';
import GoalMenu from './GoalMenu.vue';

const activeId = computed(() => state.workspace.activeTabId ?? state.workspace.tabs[0]?.id);
// Without the overview, such as in Goaal on a computer, the row is the only way to a goal, so it has all of them.
const group = computed(() => hasPlaces.value ? goalGroups.value.find(({ tabs }) => tabs.some(({ id }) => id === activeId.value)) : undefined);
const folder = computed(() => group.value?.folder ?? null);
const shownTabs = computed(() => hasPlaces.value ? group.value?.tabs ?? [] : goalGroups.value.flatMap(({ tabs }) => tabs));
const place = computed(() => placeName(openPlace.value) || '…');
const goalMenu = ref<InstanceType<typeof GoalMenu> | null>(null);

const tabsContainer = ref<HTMLElement | null>(null);

function selectButton(tabId: string): HTMLElement | null {
    return tabsContainer.value?.querySelector<HTMLElement>(`[data-select-tab="${CSS.escape(tabId)}"]`) ?? null;
}

// ---------------------------------------------------------------- tab selection & keyboard

function onTabClick(event: MouseEvent, tabId: string): void {
    const target = event.target as Element;
    if (target.closest('[data-close-tab], [data-tab-rename]')) return;
    selectTab(tabId);
}

function onTabKeydown(event: KeyboardEvent, tabId: string): void {
    if (!(event.target as Element).matches('[data-select-tab]')) return;
    const list = shownTabs.value;
    const index = list.findIndex(tab => tab.id === tabId);
    if (event.altKey && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        if (moveTabBy(tabId, event.key === 'ArrowRight' ? 1 : -1)) {
            void nextTick(() => selectButton(tabId)?.focus());
        }
        return;
    }
    let nextIndex: number;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % list.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + list.length) % list.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = list.length - 1;
    else return;
    event.preventDefault();
    const nextId = list[nextIndex]!.id;
    selectTab(nextId);
    void nextTick(() => selectButton(nextId)?.focus());
}

// Keep the active tab visible when the strip overflows.
watch(activeId, () => {
    void nextTick(() => {
        const id = activeId.value;
        if (!id) return;
        tabsContainer.value
            ?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
});

// A vertical mouse wheel scrolls the overflowing strip sideways.
function onStripWheel(event: WheelEvent): void {
    const el = tabsContainer.value;
    if (!el || el.scrollWidth <= el.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    el.scrollLeft += event.deltaY;
    event.preventDefault();
}

// ---------------------------------------------------------------- rename

function rename(tabId: string): void {
    startRenameTab(tabId);
    void nextTick(() => {
        const input = tabsContainer.value?.querySelector<HTMLInputElement>(`[data-tab-rename="${CSS.escape(tabId)}"]`);
        input?.focus();
        input?.select();
    });
}

function onTabDblclick(event: MouseEvent, tabId: string): void {
    if (!(event.target as Element).closest('[data-close-tab]')) rename(tabId);
}

function commitRename(tabId: string, event: Event): void {
    // Enter / Escape already ended the rename; the blur that follows must not commit again.
    if (state.ui.editingTabId !== tabId) return;
    commitRenameTab(tabId, (event.target as HTMLInputElement).value);
}

function onRenameKeydown(event: KeyboardEvent, tabId: string): void {
    if (event.key === 'Enter') {
        event.preventDefault();
        commitRename(tabId, event);
        void nextTick(() => selectButton(tabId)?.focus());
    } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelRenameTab();
        void nextTick(() => selectButton(tabId)?.focus());
    }
}

// ---------------------------------------------------------------- drag to reorder

const dragged = ref<string | null>(null);
const dropMarker = ref<{ id: string; isAfter: boolean } | null>(null);

function onDragStart(event: DragEvent, id: string): void {
    if (!canEdit.value || state.ui.editingTabId === id) { event.preventDefault(); return; }
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
    }
    // Later: a change of the page right now would end the drag.
    setTimeout(() => { dragged.value = id; });
}

function onDragEnd(): void {
    setTimeout(() => { dragged.value = null; });
    dropMarker.value = null;
}

function onDragOver(event: DragEvent, id: string): void {
    if (!dragged.value || dragged.value === id) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dropMarker.value = { id, isAfter: event.clientX > rect.left + rect.width / 2 };
}

function onDragLeave(event: DragEvent, id: string): void {
    const el = event.currentTarget as HTMLElement;
    if (!el.contains(event.relatedTarget as Node | null) && dropMarker.value?.id === id) dropMarker.value = null;
}

function onDrop(event: DragEvent, id: string): void {
    const from = dragged.value;
    const isAfter = dropMarker.value?.id === id && dropMarker.value.isAfter;
    dragged.value = null;
    dropMarker.value = null;
    if (!from || from === id) return;
    event.preventDefault();
    dropTab(from, id, isAfter);
}

function dropClasses(id: string): Record<string, boolean> {
    const marker = dropMarker.value?.id === id ? dropMarker.value : null;
    return { 'is-dragging': dragged.value === id, 'drop-before': marker?.isAfter === false, 'drop-after': marker?.isAfter === true };
}
</script>

<template>
  <div class="goal-tabs-row">
    <div v-if="hasPlaces" class="place-path" :class="isOverviewShown && 'is-active'">
      <button id="btn-places" type="button" class="place-button" :aria-label="t('places.overview', { name: place })" :aria-expanded="isOverviewShown" :title="place" @click="toggleOverview()">
        <component :is="places.isDrafts ? SquarePen : Layers" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span :class="folder && !isOverviewShown && 'max-sm:hidden'">{{ place }}</span>
      </button>
      <template v-if="folder && !isOverviewShown">
        <span class="place-slash" aria-hidden="true">/</span>
        <button id="btn-folder" type="button" class="place-button" :aria-label="t('folder.goals', { name: folder.name, count: shownTabs.length })" :title="folder.name" @click="showOverview(folder.id)">
          <FolderIcon class="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{{ folder.name }}</span>
        </button>
      </template>
    </div>
    <div
      id="tabs-container"
      ref="tabsContainer"
      role="tablist"
      :aria-label="folder?.name ?? t('header.goals')"
      class="no-scrollbar"
      @wheel="onStripWheel"
    >
      <div
        v-for="tab in shownTabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        role="presentation"
        :draggable="canEdit && state.ui.editingTabId !== tab.id"
        class="goal-tab"
        :class="[dropClasses(tab.id), { 'is-active': tab.id === activeId && !isOverviewShown }]"
        @click="onTabClick($event, tab.id)"
        @dblclick="onTabDblclick($event, tab.id)"
        @keydown="onTabKeydown($event, tab.id)"
        @contextmenu="state.ui.editingTabId !== tab.id && goalMenu?.open($event, { tab }, selectButton(tab.id) ?? undefined)"
        @dragstart="onDragStart($event, tab.id)"
        @dragend="onDragEnd"
        @dragover="onDragOver($event, tab.id)"
        @dragleave="onDragLeave($event, tab.id)"
        @drop="onDrop($event, tab.id)"
      >
        <input
          v-if="state.ui.editingTabId === tab.id && !isOverviewShown"
          type="text"
          :data-tab-rename="tab.id"
          aria-label="Goal name"
          :value="tab.tree.title"
          class="goal-tab-rename"
          @keydown="onRenameKeydown($event, tab.id)"
          @blur="commitRename(tab.id, $event)"
        >
        <button
          v-else
          type="button"
          role="tab"
          :data-select-tab="tab.id"
          :aria-selected="tab.id === activeId && !isOverviewShown"
          :tabindex="tab.id === activeId ? 0 : -1"
          class="goal-tab-title"
          :title="canEdit ? `${tab.tree.title} (Double-click to rename, drag or Alt+Shift+Arrow to move)` : tab.tree.title"
        >{{ tab.tree.title }}</button>
        <button
          v-if="canCloseTabs"
          type="button"
          :data-close-tab="tab.id"
          class="goal-tab-close"
          :aria-label="`Close ${tab.tree.title}`"
          title="Close goal tab"
          @click.stop="closeTab(tab.id)"
        >
          <X class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
    <button
      v-if="canEdit"
      id="btn-templates"
      type="button"
      :aria-label="t('header.newGoal')"
      :title="t('header.newGoal')"
      class="goal-tab-add"
      @click="openDialog('templates')"
    >
      <Plus class="w-4 h-4" aria-hidden="true" />
    </button>
    <GoalMenu ref="goalMenu" @rename="rename" />
  </div>
</template>

<style>
/* Tab strip: scrollable without a visible scrollbar. */
.no-scrollbar::-webkit-scrollbar { display: none; }
.no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }

/* Browser / VS Code style goal tabs: a flush strip of square tabs with dividers. The
   active tab takes the toolbar's colour and joins it, marked by an emerald top line;
   inactive tabs show their close button on hover. */
.workspace-header { --tab-surface: #FFFFFF; --tab-strip: #F7F7F3; --tab-line: #E2E3DC; --tab-hover: #F1F2EC; }
.dark .workspace-header { --tab-surface: #14161D; --tab-strip: #090A0D; --tab-line: rgba(255, 255, 255, 0.10); --tab-hover: #1B1E28; }
.goal-tabs-row {
    display: flex;
    align-items: stretch;
    border-radius: 1rem 1rem 0 0;
    background: var(--tab-strip);
    box-shadow: inset 0 -1px 0 var(--tab-line);
}
#tabs-container {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    overflow-x: auto;
}
#tabs-container:first-child { border-start-start-radius: 1rem; }
.goal-tab-add { border-start-end-radius: 1rem; }
/* Where the open goal is: the place, and its folder. */
.place-path { display: flex; align-items: center; flex-shrink: 0; position: relative; border-start-start-radius: 1rem; border-inline-end: 1px solid var(--tab-line); border-bottom: 1px solid var(--tab-line); }
.place-path.is-active { background: var(--tab-surface); border-bottom-color: transparent; }
.place-path.is-active::before { content: ''; position: absolute; inset: 0 0 auto 14px; height: 2px; background: #059669; }
.dark .place-path.is-active::before { background: #34D399; }
.place-button { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 10rem; height: 37px; padding: 0 12px; font-size: 12px; font-weight: 500; color: var(--ink-primary, #11131A); }
.dark .place-button { color: #F5F6FA; }
.place-slash { color: var(--ink-muted, #4E5666); font-size: 12px; opacity: .6; }
.place-button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.place-button:first-child { border-start-start-radius: 1rem; }
.place-button:hover { background: var(--tab-hover); }
.place-button:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: -2px; }
@media (max-width: 639px) { .place-button { max-width: 6.5rem; padding: 0 9px 0 11px; } }
.goal-tab {
    display: flex;
    align-items: center;
    flex: 0 1 200px;
    min-width: 110px;
    height: 38px;
    padding: 0 6px 0 12px;
    color: var(--ink-muted, #4E5666);
    border-right: 1px solid var(--tab-line);
    border-bottom: 1px solid var(--tab-line);
    position: relative;
}
.goal-tab:not(.is-active):hover { background: var(--tab-hover); color: var(--ink-primary, #11131A); }
.dark .goal-tab { color: var(--goaal-dark-muted, #9AA1B2); }
.dark .goal-tab:not(.is-active):hover { color: #F5F6FA; }
.goal-tab.is-active {
    background: var(--tab-surface);
    color: var(--ink-primary, #11131A);
    border-bottom-color: transparent;
}
.dark .goal-tab.is-active { color: #F5F6FA; }
.goal-tab.is-active::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    background: #059669;
}
.dark .goal-tab.is-active::before { background: #34D399; }
.goal-tab[draggable="true"] { cursor: grab; }
.goal-tab.is-dragging { opacity: .45; }
.goal-tab.drop-before { box-shadow: inset 2px 0 0 #059669; }
.goal-tab.drop-after { box-shadow: inset -2px 0 0 #059669; }
.goal-tab-title, .goal-tab-rename {
    flex: 1;
    min-width: 0;
    width: 100%;
    font-size: 12px;
    text-align: left;
}
.goal-tab-title {
    height: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}
.goal-tab.is-active .goal-tab-title { font-weight: 500; }
.goal-tab-rename { background: var(--tab-surface); border-radius: 4px; padding: 3px; outline: 1px solid #059669; }
.goal-tab-close, .goal-tab-add {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
}
.goal-tab-close { width: 22px; height: 22px; margin-inline-start: 2px; border-radius: 4px; }
/* Like VS Code: close shows on the active tab, and on others when hovered or focused. */
.goal-tab:not(.is-active) .goal-tab-close { opacity: 0; }
.goal-tab:not(.is-active):hover .goal-tab-close,
.goal-tab:not(.is-active):focus-within .goal-tab-close { opacity: 1; }
.goal-tab-add { width: 38px; color: var(--ink-muted, #4E5666); border-bottom: 1px solid var(--tab-line); }
.dark .goal-tab-add { color: var(--goaal-dark-muted, #9AA1B2); }
.goal-tab-close:hover, .goal-tab-add:hover { background: rgba(148, 163, 184, 0.16); }
.goal-tab-title:focus-visible, .goal-tab-close:focus-visible, .goal-tab-add:focus-visible {
    outline: 2px solid var(--accent-primary, #059669);
    outline-offset: -2px;
}
</style>
