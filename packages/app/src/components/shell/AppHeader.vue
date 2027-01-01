<!--
  Floating workspace header: the browser / VS Code style goal tab strip (#tabs-container),
  the title row (h1 'Goaal', progress, share and deadline chips, sync icon), undo and redo, and the "More options" menu.
  The menu stays a <details id="workspace-menu"> because tests open it via its <summary>.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import { ArrowLeft, BookOpen, CalendarClock, CircleHelp, Download, Ellipsis, History, Link, Plus, Redo2, RefreshCw, Search, Settings, Undo2, Upload, Users, X } from '@lucide/vue';
import {
    activePlaybookCopy, activeStats, canCloseTabs, cancelRenameTab, closeAttachedPlaybookGraph, closePlaybookEditor,
    closeTab, commitRenameTab, dropTab, editingPlaybook, exportGoalFile, findNode, goalTabs, importGoalFile,
    inPlaybookGraph, moveTabBy, openDeadlineDialog, openDialog, playbookLibrary, redo, rootCountdown, selectTab,
    startRenameTab, state, undo, updateTaskPlaybook,
} from '../../app/store.ts';
import { attachedPlaybooks, playbookHasUpdate } from '../../../../server/src/shared/playbooks.ts';
import { openJoin, openShare, shareIndicator } from '../../app/sharing.ts';
import { deleteDate, guest } from '../../app/guest.ts';
import { inCloud } from '../../local-api.ts';
import SyncIcon from './SyncIcon.vue';
import { openSearch, taskSearch } from '../../app/task-search.ts';
import { t } from '../../i18n/index.ts';

const tabs = computed(() => goalTabs.value);
const activeId = computed(() => editingPlaybook.value ? null : (state.workspace.activeTabId ?? goalTabs.value[0]?.id));
const returnTask = computed(() => findNode(state.ui.playbookReturnNodeId)?.node ?? null);
const canAttachEditedPlaybook = computed(() => Boolean(
    editingPlaybook.value && returnTask.value && !attachedPlaybooks(returnTask.value).some(copy => copy.playbookCopy?.sourceId === editingPlaybook.value!.id),
));

const tabsContainer = ref<HTMLElement | null>(null);
const menu = ref<HTMLDetailsElement | null>(null);
const importInput = ref<HTMLInputElement | null>(null);

function selectButton(tabId: string): HTMLElement | null {
    return tabsContainer.value?.querySelector<HTMLElement>(`[data-select-tab="${CSS.escape(tabId)}"]`) ?? null;
}

// ---------------------------------------------------------------- tab selection & keyboard

function onTabClick(event: MouseEvent, tabId: string): void {
    const target = event.target as Element;
    if (target.closest('[data-close-tab]') || target.closest('[data-tab-rename]')) return;
    selectTab(tabId);
}

function onTabKeydown(event: KeyboardEvent, tabId: string): void {
    if (!(event.target as Element).matches('[data-select-tab]')) return;
    const list = goalTabs.value;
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
    const nextId = list[nextIndex].id;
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

function onTabDblclick(event: MouseEvent, tabId: string): void {
    if ((event.target as Element).closest('[data-close-tab]')) return;
    startRenameTab(tabId);
    void nextTick(() => {
        const input = tabsContainer.value?.querySelector<HTMLInputElement>(`[data-tab-rename="${CSS.escape(tabId)}"]`);
        input?.focus();
        input?.select();
    });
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

const draggedTabId = ref<string | null>(null);
const dropMarker = ref<{ id: string; after: boolean } | null>(null);

function onDragStart(event: DragEvent, tabId: string): void {
    if (state.ui.editingTabId === tabId) { event.preventDefault(); return; }
    draggedTabId.value = tabId;
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', tabId);
    }
}

function onDragEnd(): void {
    draggedTabId.value = null;
    dropMarker.value = null;
}

function onDragOver(event: DragEvent, tabId: string): void {
    if (!draggedTabId.value || draggedTabId.value === tabId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    dropMarker.value = { id: tabId, after: event.clientX > rect.left + rect.width / 2 };
}

function onDragLeave(event: DragEvent, tabId: string): void {
    const el = event.currentTarget as HTMLElement;
    if (!el.contains(event.relatedTarget as Node | null) && dropMarker.value?.id === tabId) dropMarker.value = null;
}

function onDrop(event: DragEvent, tabId: string): void {
    const dragged = draggedTabId.value;
    if (!dragged || dragged === tabId) return;
    event.preventDefault();
    const after = dropMarker.value?.id === tabId ? dropMarker.value.after : false;
    draggedTabId.value = null;
    dropMarker.value = null;
    dropTab(dragged, tabId, after);
}

function tabClasses(tabId: string): Record<string, boolean> {
    return {
        'is-active': tabId === activeId.value,
        'is-dragging': tabId === draggedTabId.value,
        'drop-before': dropMarker.value?.id === tabId && !dropMarker.value.after,
        'drop-after': dropMarker.value?.id === tabId && dropMarker.value.after,
    };
}

// ---------------------------------------------------------------- "More options" menu

function closeMenu(focusToggle = false): void {
    const el = menu.value;
    if (!el?.open) return;
    el.open = false;
    if (focusToggle) el.querySelector('summary')?.focus();
}

// Any menu button closes the menu (its action still runs).
function onMenuClick(event: MouseEvent): void {
    if ((event.target as Element).closest('button')) closeMenu();
}

function onDocumentClick(event: MouseEvent): void {
    if (menu.value && !menu.value.contains(event.target as Node | null)) closeMenu();
}

function onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && menu.value?.open) closeMenu(true);
}

onMounted(() => {
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onDocumentKeydown);
});
onBeforeUnmount(() => {
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('keydown', onDocumentKeydown);
});

function chooseImport(): void {
    importInput.value?.click();
}

function onImportChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importGoalFile(file);
}
</script>

<template>
  <header class="app-header fixed top-3 left-3 right-3 sm:top-4 sm:left-4 sm:right-4 z-30 pointer-events-none">
    <div class="workspace-header pointer-events-auto bg-card/95 backdrop-blur-md border border-line shadow-sm rounded-2xl">
      <div class="goal-tabs-row">
        <div
          id="tabs-container"
          ref="tabsContainer"
          role="tablist"
          :aria-label="t('header.goals')"
          class="no-scrollbar"
          @wheel="onStripWheel"
        >
          <div
            v-for="tab in tabs"
            :key="tab.id"
            :data-tab-id="tab.id"
            role="presentation"
            :draggable="state.ui.editingTabId !== tab.id"
            class="goal-tab"
            :class="tabClasses(tab.id)"
            @click="onTabClick($event, tab.id)"
            @dblclick="onTabDblclick($event, tab.id)"
            @keydown="onTabKeydown($event, tab.id)"
            @dragstart="onDragStart($event, tab.id)"
            @dragend="onDragEnd"
            @dragover="onDragOver($event, tab.id)"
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
              :tabindex="tab.id === activeId ? 0 : -1"
              class="goal-tab-title"
              :title="`${tab.tree.title} (Double-click to rename, drag or Alt+Shift+Arrow to move)`"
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
          id="btn-templates"
          type="button"
          :aria-label="t('header.newGoal')"
          :title="t('header.newGoal')"
          class="goal-tab-add"
          @click="openDialog('templates')"
        >
          <Plus class="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div class="flex items-center justify-between gap-2 px-3 sm:px-4 py-2">
        <div class="min-w-0 flex items-center gap-2 sm:gap-3">
          <button
            v-if="activePlaybookCopy"
            id="btn-playbook-back"
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold border border-line bg-card/90 text-ink hover:bg-subtle inline-flex items-center gap-1.5 shrink-0 transition-colors"
            @click="closeAttachedPlaybookGraph()"
          >
            <ArrowLeft class="w-3.5 h-3.5" aria-hidden="true" />Back
          </button>
          <button
            v-else-if="editingPlaybook"
            id="btn-playbook-done"
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold border border-line bg-card/90 text-ink hover:bg-subtle inline-flex items-center gap-1.5 shrink-0 transition-colors"
            @click="closePlaybookEditor(false)"
          >
            <ArrowLeft class="w-3.5 h-3.5" aria-hidden="true" />Back
          </button>
          <h1 class="text-sm font-semibold text-ink">{{ inPlaybookGraph ? 'Playbook' : 'Goaal' }}</h1>
          <span v-if="!editingPlaybook" id="header-stats" class="text-xs text-muted whitespace-nowrap">{{ t('header.complete', { progress: activeStats.progress }) }}</span>
          <span
            v-if="rootCountdown"
            class="header-countdown hidden sm:inline-block text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md border whitespace-nowrap"
            :class="rootCountdown.badgeClass"
            :title="`Goal deadline: ${rootCountdown.label}`"
          >{{ rootCountdown.compactLabel }}</span>
          <span
            id="share-indicator"
            class="share-indicator truncate text-[11px] font-semibold text-emerald-600 dark:text-emerald-300 whitespace-nowrap"
            :hidden="!shareIndicator"
            :title="shareIndicator?.title"
          >{{ shareIndicator?.text }}</span>
          <button
            v-if="inCloud"
            id="btn-guest"
            type="button"
            class="shrink-0 rounded-md border border-line px-2 py-0.5 text-[11px] font-medium text-muted whitespace-nowrap hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"
            aria-haspopup="dialog"
            title="When your goals are deleted, and how to keep them"
            @click="openDialog('guest')"
          >{{ t('header.guest') }}<span v-if="guest.expiresAt" class="hidden sm:inline"> · {{ t('header.keptUntil', { date: deleteDate('short') }) }}</span></button>
          <SyncIcon />
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button
            v-if="activePlaybookCopy && playbookHasUpdate(activePlaybookCopy.copy, playbookLibrary)"
            id="btn-playbook-copy-update"
            type="button"
            class="h-7 px-2.5 mr-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1 transition-colors"
            title="Update from library (keeps ticks on unchanged steps)"
            @click="updateTaskPlaybook(activePlaybookCopy.task.id, activePlaybookCopy.copy.id)"
          >
            <RefreshCw class="w-3 h-3" aria-hidden="true" />Update
          </button>
          <button
            v-else-if="editingPlaybook && canAttachEditedPlaybook && returnTask"
            id="btn-playbook-done-attach"
            type="button"
            class="h-7 px-2.5 mr-1 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors"
            @click="closePlaybookEditor(true)"
          >Done &amp; attach</button>
          <button
            id="btn-search"
            type="button"
            class="header-history"
            :aria-label="t('header.search')"
            :title="`${t('header.search')} (Ctrl/Cmd+K)`"
            aria-haspopup="dialog"
            :aria-expanded="taskSearch.open"
            @click="openSearch()"
          >
            <Search class="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            id="btn-undo"
            type="button"
            class="header-history"
            :aria-label="t('header.undo')"
            :title="`${t('header.undo')} (Ctrl/Cmd+Z)`"
            :disabled="!state.ui.canUndo"
            @click="undo()"
          >
            <Undo2 class="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            id="btn-redo"
            type="button"
            class="header-history"
            :aria-label="t('header.redo')"
            :title="`${t('header.redo')} (Ctrl/Cmd+Shift+Z)`"
            :disabled="!state.ui.canRedo"
            @click="redo()"
          >
            <Redo2 class="w-4 h-4" aria-hidden="true" />
          </button>
          <details id="workspace-menu" ref="menu" class="relative" @click="onMenuClick">
            <summary
              :aria-label="t('header.moreOptions')"
              :title="t('header.moreOptions')"
              class="workspace-menu-toggle flex items-center justify-center w-9 h-9 rounded-xl text-muted hover:bg-subtle cursor-pointer"
            >
              <Ellipsis class="w-4 h-4" aria-hidden="true" />
            </summary>
            <div class="workspace-menu-panel absolute right-0 top-full mt-2 w-52 p-1.5 bg-card border border-line rounded-2xl shadow-lg z-10">
              <Button
                id="btn-playbooks"
                text
                severity="secondary"
                class="workspace-menu-action"
                aria-haspopup="dialog"
                title="Create and edit reusable playbooks"
                @click="openDialog('playbooks')"
              >
                <BookOpen class="w-3.5 h-3.5" aria-hidden="true" /><span>Playbooks</span>
              </Button>
              <Button
                id="btn-history"
                text
                severity="secondary"
                class="workspace-menu-action"
                aria-haspopup="dialog"
                title="Preview and restore earlier versions of this goal"
                @click="openDialog('history')"
              >
                <History class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.goalHistory') }}</span>
              </Button>
              <Button
                id="btn-edit-deadline"
                text
                severity="secondary"
                class="workspace-menu-action"
                title="Set or edit goal deadline"
                @click="openDeadlineDialog"
              >
                <CalendarClock class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.goalDeadline') }}</span>
              </Button>
              <Button
                id="btn-share"
                text
                severity="secondary"
                class="workspace-menu-action"
                aria-haspopup="dialog"
                title="See who is on this goal, and invite people"
                @click="openShare"
              >
                <Users class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.members') }}</span>
              </Button>
              <Button
                id="btn-join-share"
                text
                severity="secondary"
                class="workspace-menu-action"
                title="Add a goal someone shared with you"
                @click="openJoin"
              >
                <Link class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.joinSharedGoal') }}</span>
              </Button>
              <Button
                id="btn-export"
                text
                severity="secondary"
                class="workspace-menu-action"
                title="Save this goal to a JSON file, with its notes, images and files"
                @click="exportGoalFile"
              >
                <Download class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.exportGoal') }}</span>
              </Button>
              <Button
                id="btn-import"
                text
                severity="secondary"
                class="workspace-menu-action"
                title="Add a goal from a JSON file, next to your other goals"
                @click="chooseImport"
              >
                <Upload class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.importGoal') }}</span>
              </Button>
              <Button
                id="btn-settings"
                text
                severity="secondary"
                class="workspace-menu-action"
                aria-haspopup="dialog"
                title="Dark mode, wheel zoom, Allow Review, MCP / CLI, and your whole workspace in a file"
                @click="openDialog('settings')"
              >
                <Settings class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.settings') }}</span>
              </Button>
              <Button
                id="btn-manual"
                text
                severity="secondary"
                class="workspace-menu-action"
                title="How to use Goaal"
                @click="openDialog('manual')"
              >
                <CircleHelp class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('header.manual') }}</span>
              </Button>
              <input id="input-import" ref="importInput" type="file" accept=".json" class="hidden" @change="onImportChange">
            </div>
          </details>
        </div>
      </div>
      <!-- SyncIcon shows this; only an error, which needs someone to act, is also in words. -->
      <p
        id="save-status"
        role="status"
        aria-live="polite"
        :data-state="state.ui.saveStatus.state"
        :class="state.ui.saveStatus.state === 'error' ? 'px-4 pb-2 text-[11px] text-rose-700 dark:text-rose-300' : 'sr-only'"
      >{{ state.ui.saveStatus.message }}</p>
    </div>
  </header>
</template>

<style>
/* While the menu is open, lift the header above the chat panel (z-40), so the menu stays usable. */
header.app-header:has(#workspace-menu[open]) { z-index: 50; }
/* Keep the floating header clear of notches (viewport-fit=cover). */
header.app-header {
    top: calc(0.75rem + env(safe-area-inset-top));
    left: calc(0.75rem + env(safe-area-inset-left));
    right: calc(0.75rem + env(safe-area-inset-right));
}
@media (min-width: 640px) {
    header.app-header {
        top: calc(1rem + env(safe-area-inset-top));
        left: calc(1rem + env(safe-area-inset-left));
        right: calc(1rem + env(safe-area-inset-right));
    }
}

/* Tab strip: scrollable without a visible scrollbar. */
.no-scrollbar::-webkit-scrollbar { display: none; }
.no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }

/* Undo and redo. */
.header-history { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 0.75rem; color: var(--ink-muted, #4E5666); }
.dark .header-history { color: var(--goaal-dark-muted, #9AA1B2); }
.header-history:hover:not(:disabled) { background: rgba(148, 163, 184, 0.16); color: var(--ink-primary, #11131A); }
.header-history:disabled { opacity: .35; cursor: default; }
.header-history:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: -2px; }

/* "More options" menu (a <details>). */
.workspace-menu-toggle { list-style: none; }
.workspace-menu-toggle::-webkit-details-marker { display: none; }
.workspace-menu-panel { max-height: calc(100dvh - 100px); overflow-y: auto; }
.workspace-menu-action.p-button {
    display: flex;
    width: 100%;
    justify-content: flex-start;
    gap: 0.5rem;
    padding: 0.625rem 0.75rem;
    border-radius: 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    text-align: left;
}
.workspace-menu-action:focus-visible,
.workspace-menu-toggle:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: 2px; }
#save-status[data-state="saved"] { display: none; }

/* Browser / VS Code style goal tabs: a flush strip of square tabs with dividers. The
   active tab takes the toolbar's colour and joins it, marked by an emerald top line;
   inactive tabs show their close button on hover. */
.workspace-header { --tab-surface: #FFFFFF; --tab-strip: #F7F7F3; --tab-line: #E2E3DC; --tab-hover: #F1F2EC; }
.dark .workspace-header { --tab-surface: #14161D; --tab-strip: #090A0D; --tab-line: rgba(255, 255, 255, 0.10); --tab-hover: #1B1E28; }
.goal-tabs-row {
    display: flex;
    align-items: stretch;
    border-radius: 1rem 1rem 0 0;
    overflow: hidden;
    background: var(--tab-strip);
    box-shadow: inset 0 -1px 0 var(--tab-line);
}
#tabs-container {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    overflow-x: auto;
}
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
.goal-tab-close { width: 22px; height: 22px; margin-left: 4px; border-radius: 4px; }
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
