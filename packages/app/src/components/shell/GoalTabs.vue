<!--
  The goals of the open place, as a browser / VS Code style tab strip (#tabs-container), after the menu of places. In a
  workspace with folders, each folder comes first, with its goals after its name, then the goals in no folder.
  A goal goes in or out of a folder by dragging, or with its menu: the button on the open goal, a right click, or the menu
  key (Shift+F10).
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Menu from 'primevue/menu';
import type { MenuItem } from 'primevue/menuitem';
import { Check, ChevronDown, ChevronRight, EllipsisVertical, Folder as FolderIcon, Plus, X } from '@lucide/vue';
import { canEdit, isOwner } from '../../app/access.ts';
import { askMove, hasPlaces } from '../../app/places.ts';
import {
    askFolder, canCloseTabs, cancelRenameTab, closeTab, commitRenameTab, dropFolder, dropTab, goalGroups, moveFolderBy, moveTabBy, openDialog,
    putInFolder, removeFolder, selectTab, startRenameTab, state, toggleFolder,
} from '../../app/store.ts';
import type { AppTab } from '../../app/model.ts';
import { person } from '../../local-api.ts';
import type { Folder } from '../../../../server/src/shared/types.ts';
import { t } from '../../i18n/index.ts';
import PlaceMenu from './PlaceMenu.vue';

const activeId = computed(() => state.workspace.activeTabId ?? state.workspace.tabs[0]?.id);
const hasFolders = computed(() => Boolean(state.workspace.folders?.length));
const isClosed = (folder: Folder | null): boolean => folder !== null && state.ui.closedFolders.includes(folder.id);
const shownTabs = computed(() => goalGroups.value.flatMap(({ folder, tabs }) => isClosed(folder) ? [] : tabs));
// The one that the Tab key goes to.
const focusId = computed(() => shownTabs.value.find(({ id }) => id === activeId.value)?.id ?? shownTabs.value[0]?.id);

const tabsContainer = ref<HTMLElement | null>(null);

function selectButton(tabId: string): HTMLElement | null {
    return tabsContainer.value?.querySelector<HTMLElement>(`[data-select-tab="${CSS.escape(tabId)}"]`) ?? null;
}

// ---------------------------------------------------------------- tab selection & keyboard

function onTabClick(event: MouseEvent, tabId: string): void {
    const target = event.target as Element;
    if (target.closest('[data-close-tab], [data-goal-menu], [data-tab-rename]')) return;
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

function onFolderKeydown(event: KeyboardEvent, id: string): void {
    if (!event.altKey || !event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    if (moveFolderBy(id, event.key === 'ArrowRight' ? 1 : -1)) void nextTick(() => folderButton(id)?.focus());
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
    if (!(event.target as Element).closest('[data-close-tab], [data-goal-menu]')) rename(tabId);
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

// ---------------------------------------------------------------- the menu of a goal or a folder

const menu = ref<InstanceType<typeof Menu> | null>(null);
const menuOf = ref<{ tab?: AppTab; folder?: Folder }>({});
const folderButton = (id: string): HTMLElement | null => tabsContainer.value?.querySelector<HTMLElement>(`[data-toggle-folder="${CSS.escape(id)}"]`) ?? null;
// Guests, Goaal on a computer and older servers have neither folders nor other places.
const hasGoalMenu = computed(() => person !== null && hasPlaces.value && (canEdit.value || isOwner.value));

const items = computed<MenuItem[]>(() => {
    const { tab, folder } = menuOf.value;
    if (folder) return [
        { label: t('folder.rename'), command: () => askFolder({ id: folder.id }) },
        { label: t('folder.left'), disabled: state.workspace.folders?.[0]?.id === folder.id, command: () => moveFolderBy(folder.id, -1) },
        { label: t('folder.right'), disabled: state.workspace.folders?.at(-1)?.id === folder.id, command: () => moveFolderBy(folder.id, 1) },
        ...(isOwner.value ? [{ separator: true }, { label: t('folder.delete'), command: () => removeFolder(folder.id) }] : []),
    ];
    if (!tab) return [];
    const { folders } = state.workspace;
    const isIn = folders?.some(({ id }) => id === tab.folderId);
    return [
        { label: t('goal.rename'), command: () => rename(tab.id) },
        ...(folders ? [{
            label: t('folder.putIn'),
            items: [
                ...(folders.length ? [{ label: t('folder.none'), chosen: !isIn, command: () => { putInFolder(tab.id, null); } }] : []),
                ...folders.map(({ id, name }) => ({ label: name, chosen: tab.folderId === id, isFolder: true, command: () => { putInFolder(tab.id, id); } })),
                { label: t('folder.newIn'), command: () => askFolder({ tabId: tab.id }) },
            ],
        }] : []),
        ...(isOwner.value ? [{ separator: true }, { label: t('move.action'), command: () => askMove(tab.id) }] : []),
        ...(canCloseTabs.value ? [{ label: t('goal.delete'), command: () => closeTab(tab.id) }] : []),
    ];
});

function openMenu(event: Event, of: { tab?: AppTab; folder?: Folder }, target = event.currentTarget as HTMLElement): void {
    if (of.folder ? !canEdit.value : !hasGoalMenu.value || !canEdit.value) return;
    event.preventDefault();
    menuOf.value = of;
    // The menu goes back to this element with the focus.
    void nextTick(() => menu.value?.show({ ...event, currentTarget: target } as unknown as Event));
}

// ---------------------------------------------------------------- drag to reorder, and in or out of a folder

const dragged = ref<{ kind: 'goal' | 'folder'; id: string } | null>(null);
const dropMarker = ref<{ id: string; at: 'before' | 'after' | 'in' } | null>(null);
// A goal in a folder can always go out, also when there is no other goal to drop it on.
const showsDropOut = computed(() => dragged.value?.kind === 'goal' && goalGroups.value.some(({ folder, tabs }) => folder && tabs.some(({ id }) => id === dragged.value!.id)));

function onDragStart(event: DragEvent, kind: 'goal' | 'folder', id: string): void {
    if (!canEdit.value || state.ui.editingTabId === id) { event.preventDefault(); return; }
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
    }
    // Later: a change of the page right now would end the drag.
    setTimeout(() => { dragged.value = { kind, id }; });
}

function onDragEnd(): void {
    setTimeout(() => { dragged.value = null; });
    dropMarker.value = null;
}

function mark(event: DragEvent, id: string, at?: 'in'): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dropMarker.value = { id, at: at ?? (event.clientX > rect.left + rect.width / 2 ? 'after' : 'before') };
}

function onTabDragOver(event: DragEvent, tabId: string): void {
    if (dragged.value?.kind === 'goal' && dragged.value.id !== tabId) mark(event, tabId);
}

function onFolderDragOver(event: DragEvent, id: string): void {
    if (dragged.value?.kind === 'goal') mark(event, id, 'in');
    else if (dragged.value && dragged.value.id !== id) mark(event, id);
}

function onDragLeave(event: DragEvent, id: string): void {
    const el = event.currentTarget as HTMLElement;
    if (!el.contains(event.relatedTarget as Node | null) && dropMarker.value?.id === id) dropMarker.value = null;
}

function onDrop(event: DragEvent, targetId: string | null): void {
    const from = dragged.value;
    const at = dropMarker.value?.id === targetId ? dropMarker.value.at : 'before';
    dragged.value = null;
    dropMarker.value = null;
    if (!from || from.id === targetId) return;
    event.preventDefault();
    if (from.kind === 'folder') { if (targetId) dropFolder(from.id, targetId, at === 'after'); }
    else if (targetId === null || at === 'in') putInFolder(from.id, targetId);
    else dropTab(from.id, targetId, at === 'after');
}

function dropClasses(id: string): Record<string, boolean> {
    const at = dropMarker.value?.id === id ? dropMarker.value.at : '';
    return { 'is-dragging': dragged.value?.id === id, 'drop-before': at === 'before', 'drop-after': at === 'after', 'drop-in': at === 'in' };
}
</script>

<template>
  <div class="goal-tabs-row">
    <PlaceMenu v-if="hasPlaces" />
    <div
      id="tabs-container"
      ref="tabsContainer"
      :role="hasFolders ? 'group' : 'tablist'"
      :aria-label="t('header.goals')"
      class="no-scrollbar"
      @wheel="onStripWheel"
    >
      <template v-for="group in goalGroups" :key="group.folder?.id ?? ''">
        <div
          v-if="group.folder"
          :data-folder-id="group.folder.id"
          class="goal-folder"
          :class="[dropClasses(group.folder.id), isClosed(group.folder) && group.tabs.some(({ id }) => id === activeId) && 'has-active']"
          :draggable="canEdit"
          @dragstart="onDragStart($event, 'folder', group.folder.id)"
          @dragend="onDragEnd"
          @dragover="onFolderDragOver($event, group.folder.id)"
          @dragleave="onDragLeave($event, group.folder.id)"
          @drop="onDrop($event, group.folder.id)"
          @contextmenu="openMenu($event, { folder: group.folder }, folderButton(group.folder.id)!)"
        >
          <button
            type="button"
            :data-toggle-folder="group.folder.id"
            class="goal-folder-title"
            :aria-expanded="!isClosed(group.folder)"
            :aria-label="t('folder.goals', { name: group.folder.name, count: group.tabs.length })"
            :title="group.folder.name"
            @click="toggleFolder(group.folder.id)"
            @keydown="onFolderKeydown($event, group.folder.id)"
          >
            <component :is="isClosed(group.folder) ? ChevronRight : ChevronDown" class="h-3 w-3 shrink-0 rtl:-scale-x-100" aria-hidden="true" />
            <span>{{ group.folder.name }}</span>
            <span class="shrink-0 font-mono text-[10px] font-normal">{{ group.tabs.length }}</span>
          </button>
          <button
            v-if="canEdit"
            type="button"
            :data-folder-menu="group.folder.id"
            class="goal-tab-menu"
            aria-haspopup="menu"
            :aria-label="t('folder.menu', { name: group.folder.name })"
            :title="t('folder.menu', { name: group.folder.name })"
            @click.stop="openMenu($event, { folder: group.folder })"
          >
            <EllipsisVertical class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div v-if="group.tabs.length && !isClosed(group.folder)" class="goal-group" :role="hasFolders ? 'tablist' : 'presentation'" :aria-label="hasFolders ? group.folder?.name ?? t('folder.none') : undefined">
          <div
            v-for="tab in group.tabs"
            :key="tab.id"
            :data-tab-id="tab.id"
            role="presentation"
            :draggable="canEdit && state.ui.editingTabId !== tab.id"
            class="goal-tab"
            :class="[dropClasses(tab.id), { 'is-active': tab.id === activeId, 'has-menu': tab.id === activeId && hasGoalMenu && canEdit }]"
            @click="onTabClick($event, tab.id)"
            @dblclick="onTabDblclick($event, tab.id)"
            @keydown="onTabKeydown($event, tab.id)"
            @contextmenu="openMenu($event, { tab }, selectButton(tab.id) ?? undefined)"
            @dragstart="onDragStart($event, 'goal', tab.id)"
            @dragend="onDragEnd"
            @dragover="onTabDragOver($event, tab.id)"
            @dragleave="onDragLeave($event, tab.id)"
            @drop="onDrop($event, tab.id)"
          >
            <input
              v-if="state.ui.editingTabId === tab.id"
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
              :aria-selected="tab.id === activeId"
              :tabindex="tab.id === focusId ? 0 : -1"
              class="goal-tab-title"
              :title="canEdit ? `${tab.tree.title} (Double-click to rename, drag or Alt+Shift+Arrow to move)` : tab.tree.title"
            >{{ tab.tree.title }}</button>
            <button
              v-if="tab.id === activeId && hasGoalMenu && canEdit"
              type="button"
              :data-goal-menu="tab.id"
              class="goal-tab-menu"
              aria-haspopup="menu"
              :aria-label="t('goal.menu', { title: tab.tree.title })"
              :title="t('goal.menu', { title: tab.tree.title })"
              @click.stop="openMenu($event, { tab })"
            >
              <EllipsisVertical class="h-3.5 w-3.5" aria-hidden="true" />
            </button>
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
      </template>
      <div
        v-if="showsDropOut"
        data-drop-out
        class="goal-drop-out"
        :class="dropMarker?.id === '' && 'is-over'"
        @dragover="mark($event, '', 'in')"
        @dragleave="onDragLeave($event, '')"
        @drop="onDrop($event, null)"
      >{{ t('folder.dropOut') }}</div>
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
    <Menu ref="menu" :model="items" popup class="goal-menu text-xs" :pt="{ item: ({ context }: { context: { item: MenuItem } }) => ({ 'aria-current': context.item.chosen ? 'true' : undefined }) }">
      <template #itemicon="{ item }">
        <Check v-if="item.chosen" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <FolderIcon v-else-if="item.isFolder" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span v-else class="w-3.5 shrink-0" />
      </template>
    </Menu>
  </div>
</template>

<style>
.goal-menu { max-width: min(18rem, calc(100vw - 1rem)); max-height: 70dvh; overflow-y: auto; }
.goal-menu .p-menu-item-label { overflow-wrap: anywhere; }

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
/* The goals of one folder, or all goals without folders. The strip lays out what is in them. */
.goal-group { display: contents; }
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
.goal-tab-close, .goal-tab-menu, .goal-tab-add {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
}
.goal-tab-close, .goal-tab-menu { width: 22px; height: 22px; margin-inline-start: 2px; border-radius: 4px; }
/* Room for both buttons. */
.goal-tab.has-menu { min-width: 136px; }
/* Like VS Code: close shows on the active tab, and on others when hovered or focused. */
.goal-tab:not(.is-active) .goal-tab-close { opacity: 0; }
.goal-tab:not(.is-active):hover .goal-tab-close,
.goal-tab:not(.is-active):focus-within .goal-tab-close { opacity: 1; }
.goal-tab-add { width: 38px; color: var(--ink-muted, #4E5666); border-bottom: 1px solid var(--tab-line); }
.dark .goal-tab-add { color: var(--goaal-dark-muted, #9AA1B2); }
.goal-tab-close:hover, .goal-tab-menu:hover, .goal-tab-add:hover { background: rgba(148, 163, 184, 0.16); }
.goal-tab-title:focus-visible, .goal-tab-close:focus-visible, .goal-tab-menu:focus-visible, .goal-tab-add:focus-visible, .goal-folder-title:focus-visible {
    outline: 2px solid var(--accent-primary, #059669);
    outline-offset: -2px;
}

/* A folder: its name before its goals. */
.goal-folder {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    max-width: 200px;
    height: 38px;
    padding: 0 4px 0 0;
    background: var(--tab-hover);
    color: var(--ink-muted, #4E5666);
    border-inline-end: 1px solid var(--tab-line);
    border-bottom: 1px solid var(--tab-line);
    position: relative;
}
.dark .goal-folder { color: var(--goaal-dark-muted, #9AA1B2); }
.goal-folder-title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 100%;
    padding: 0 4px 0 10px;
    font-size: 12px;
    font-weight: 600;
}
.goal-folder-title span:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.goal-folder[draggable="true"] { cursor: grab; }
.goal-folder.is-dragging { opacity: .45; }
.goal-folder.drop-before { box-shadow: inset 2px 0 0 #059669; }
.goal-folder.drop-after { box-shadow: inset -2px 0 0 #059669; }
.goal-folder.drop-in { box-shadow: inset 0 0 0 2px #059669; }
/* The open goal is in it, and not shown. */
.goal-folder.has-active::before { content: ''; position: absolute; inset: 0 0 auto; height: 2px; background: #059669; }
.goal-drop-out {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    height: 38px;
    padding: 0 12px;
    font-size: 11px;
    color: var(--ink-muted, #4E5666);
    border: 1px dashed #059669;
    border-radius: 6px;
}
.dark .goal-drop-out { color: var(--goaal-dark-muted, #9AA1B2); }
.goal-drop-out.is-over { background: rgba(5, 150, 105, 0.14); }
</style>
