<!--
  Floating workspace header: the open place and the goal tabs (GoalTabs.vue),
  the title row (h1 'Goaal', progress, share and deadline chips, sync icon), undo and redo, and the "More options" menu.
  The menu stays a <details id="workspace-menu"> because tests open it via its <summary>.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import { ArrowLeft, BookOpen, CalendarClock, CircleHelp, Download, Ellipsis, Eye, History, Link, LogIn, Redo2, RefreshCw, Search, Settings, Undo2, Upload, UserRound, Users } from '@lucide/vue';
import {
    activePlaybookCopy, activeStats, closeAttachedPlaybookGraph, closePlaybookEditor, editingPlaybook, exportGoalFile, findNode,
    hasMap, importGoalFile, inPlaybookGraph, openDeadlineDialog, openDialog, playbookLibrary, redo, rootCountdown, state, undo,
    updateTaskPlaybook,
} from '../../app/store.ts';
import { canEdit, canOnlyAdd, canOnlyLook, isOwner } from '../../app/access.ts';
import { attachedPlaybooks, playbookHasUpdate } from '../../../../server/src/shared/playbooks.ts';
import { openJoin, openShare, shareIndicator } from '../../app/sharing.ts';
import { deleteDate, guest } from '../../app/guest.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { isGuest, person } from '../../local-api.ts';
import { isOverviewShown } from '../../app/overview.ts';
import GoalTabs from './GoalTabs.vue';
import SyncIcon from './SyncIcon.vue';
import { openSearch, taskSearch } from '../../app/task-search.ts';
import { t } from '../../i18n/index.ts';

// What is about the open goal is not shown over the overview.
const showsMap = computed(() => hasMap.value && !isOverviewShown.value);
const showsGoal = computed(() => showsMap.value && !editingPlaybook.value);
// It has buttons of its own. On a phone, they take the place of some others.
const isPlaybookShown = computed(() => showsMap.value && inPlaybookGraph.value);
const returnTask = computed(() => findNode(state.ui.playbookReturnNodeId)?.node ?? null);
const canAttachEditedPlaybook = computed(() => Boolean(
    canEdit.value && editingPlaybook.value && returnTask.value && !attachedPlaybooks(returnTask.value).some(copy => copy.playbookCopy?.sourceId === editingPlaybook.value!.id),
));

const menu = ref<HTMLDetailsElement | null>(null);
const importInput = ref<HTMLInputElement | null>(null);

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
    if (event.key !== 'Escape' || !menu.value?.open) return;
    event.preventDefault();
    closeMenu(true);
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
  <header :class="isOverviewShown && 'is-overview'" class="app-header fixed top-3 left-3 right-3 sm:top-4 sm:left-4 sm:right-4 z-30 pointer-events-none">
    <div class="workspace-header bg-card/95 backdrop-blur-md border border-line shadow-sm rounded-2xl">
      <GoalTabs v-show="!isOverviewShown" />

      <div class="header-row flex items-center justify-between gap-2 px-3 sm:px-4 py-2">
        <div class="header-info min-w-0 flex items-center gap-2 sm:gap-3">
          <button
            v-if="showsMap && activePlaybookCopy"
            id="btn-playbook-back"
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold border border-line bg-card/90 text-ink hover:bg-subtle inline-flex items-center gap-1.5 shrink-0 transition-colors"
            @click="closeAttachedPlaybookGraph()"
          >
            <ArrowLeft class="w-3.5 h-3.5" aria-hidden="true" />Back
          </button>
          <button
            v-else-if="showsMap && editingPlaybook"
            id="btn-playbook-done"
            type="button"
            class="h-7 px-2.5 rounded-lg text-xs font-semibold border border-line bg-card/90 text-ink hover:bg-subtle inline-flex items-center gap-1.5 shrink-0 transition-colors"
            @click="closePlaybookEditor(false)"
          >
            <ArrowLeft class="w-3.5 h-3.5" aria-hidden="true" /><span :class="canAttachEditedPlaybook && 'max-sm:sr-only'">Back</span>
          </button>
          <h1 class="header-name text-sm font-semibold text-ink" :class="showsMap && canAttachEditedPlaybook && 'max-sm:sr-only'">{{ isPlaybookShown ? 'Playbook' : 'Goaal' }}</h1>
          <span v-if="showsGoal" id="header-stats" class="text-xs text-muted whitespace-nowrap" :class="(person || isGuest) && 'min-w-0 truncate'">{{ t('header.complete', { progress: activeStats.progress }) }}</span>
          <span v-if="canOnlyLook" id="only-look" role="status" class="inline-flex shrink-0 items-center gap-1 rounded-md bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted" :title="t('access.look')">
            <Eye class="h-3 w-3 shrink-0" aria-hidden="true" /><span class="max-sm:sr-only">{{ t('access.look') }}</span>
          </span>
          <span
            v-if="rootCountdown && showsGoal"
            class="header-countdown hidden sm:inline-block text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md border whitespace-nowrap"
            :class="rootCountdown.badgeClass"
            :title="`Goal deadline: ${rootCountdown.label}`"
          >{{ rootCountdown.compactLabel }}</span>
          <span
            id="share-indicator"
            class="share-indicator truncate text-[11px] font-semibold text-emerald-600 dark:text-emerald-300 whitespace-nowrap"
            :hidden="!shareIndicator || !showsGoal"
            :title="shareIndicator?.title"
          >{{ shareIndicator?.text }}</span>
          <button
            v-if="isGuest"
            id="btn-guest"
            type="button"
            :class="isPlaybookShown && 'max-sm:hidden'"
            class="shrink-0 rounded-md border border-line px-2 py-0.5 text-[11px] font-medium text-muted whitespace-nowrap hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"
            aria-haspopup="dialog"
            title="When your goals are deleted, and how to keep them"
            @click="openDialog('guest')"
          >{{ t('header.guest') }}<span v-if="guest.expiresAt" class="hidden sm:inline"> · {{ t('header.keptUntil', { date: deleteDate('short') }) }}</span></button>
          <button
            v-else-if="person"
            id="btn-account"
            type="button"
            :class="isPlaybookShown && 'max-sm:hidden'"
            class="shrink-0 sm:shrink sm:min-w-0 rounded-md border border-slate-200 dark:border-neutral-700 px-1.5 sm:px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-neutral-300 whitespace-nowrap hover:bg-slate-100 dark:hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
            aria-haspopup="dialog"
            :aria-label="`${t('account.title')}: ${person.email}`"
            :title="person.email"
            @click="openDialog('account')"
          ><span v-if="isOverviewShown" aria-hidden="true">{{ person.email.charAt(0).toUpperCase() }}</span><template v-else><UserRound class="sm:hidden w-3.5 h-3.5" aria-hidden="true" /><span class="hidden sm:block max-w-[14rem] truncate">{{ person.email }}</span></template></button>
          <SyncIcon />
        </div>
        <div class="header-actions flex items-center gap-1 shrink-0">
          <button
            v-if="showsMap && canEdit && activePlaybookCopy && playbookHasUpdate(activePlaybookCopy.copy, playbookLibrary)"
            id="btn-playbook-copy-update"
            type="button"
            class="h-7 px-2.5 mr-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1 transition-colors"
            title="Update from library (keeps ticks on unchanged steps)"
            @click="updateTaskPlaybook(activePlaybookCopy.task.id, activePlaybookCopy.copy.id)"
          >
            <RefreshCw class="w-3 h-3" aria-hidden="true" />Update
          </button>
          <button
            v-else-if="showsMap && canAttachEditedPlaybook && returnTask"
            id="btn-playbook-done-attach"
            type="button"
            class="h-7 px-2.5 mr-1 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-500 transition-colors"
            @click="closePlaybookEditor(true)"
          >Done &amp; attach</button>
          <button
            v-if="!canOnlyAdd"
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
            v-if="!isOverviewShown || (canEdit && state.ui.canUndo)"
            id="btn-undo"
            type="button"
            class="header-history"
            :aria-label="t('header.undo')"
            :title="`${t('header.undo')} (Ctrl/Cmd+Z)`"
            :disabled="!canEdit || !state.ui.canUndo"
            @click="undo()"
          >
            <Undo2 class="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            v-if="!isOverviewShown || (canEdit && state.ui.canRedo)"
            id="btn-redo"
            type="button"
            class="header-history"
            :aria-label="t('header.redo')"
            :title="`${t('header.redo')} (Ctrl/Cmd+Shift+Z)`"
            :disabled="!canEdit || !state.ui.canRedo"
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
                v-if="!canOnlyAdd"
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
                v-if="showsMap"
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
                v-if="showsGoal && canEdit"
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
                v-if="showsGoal && isOwner"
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
                v-if="isOwner"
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
                v-if="showsMap"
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
                v-if="canEdit"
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
                v-if="canSignIn && isGuest"
                id="btn-sign-in"
                text
                severity="secondary"
                class="workspace-menu-action"
                @click="openSignIn()"
              >
                <LogIn class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('signIn.title') }}</span>
              </Button>
              <Button
                v-else-if="person"
                id="btn-menu-account"
                text
                severity="secondary"
                class="workspace-menu-action"
                aria-haspopup="dialog"
                @click="openDialog('account')"
              >
                <UserRound class="w-3.5 h-3.5" aria-hidden="true" /><span>{{ t('account.short') }}</span>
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
      >{{ canOnlyAdd ? '' : state.ui.saveStatus.message }}</p>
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

.workspace-header { pointer-events: auto; }
/* Over the overview there is no bar: the name, and the buttons in a pill. What scrolls by fades out under them. */
header.app-header.is-overview { top: 0; left: 0; right: 0; padding: calc(1rem + env(safe-area-inset-top)) 1rem 1.5rem; background: linear-gradient(var(--surface-canvas) 45%, transparent); }
.is-overview .workspace-header { border: 0; background: none; box-shadow: none; backdrop-filter: none; pointer-events: none; }
.is-overview .header-row { padding: 0; }
.is-overview .header-name { padding-inline-start: .25rem; font: 700 1.0625rem/1 var(--font-display); letter-spacing: var(--tracking-display); }
.is-overview .header-info { flex: 1; }
.is-overview .header-actions, .is-overview #btn-account, .is-overview #btn-guest { pointer-events: auto; }
.is-overview #btn-account, .is-overview #btn-guest { margin-inline-start: auto; }
.is-overview #btn-account { display: flex; align-items: center; justify-content: center; width: 2.25rem; height: 2.25rem; padding: 0; border: 0; border-radius: 50%; font: 600 .8125rem/1 var(--font-display); color: var(--ink-primary); background: var(--surface-subtle); }
.is-overview #btn-guest { height: 2.25rem; padding-inline: .875rem; border: 0; border-radius: 999px; background: var(--surface-subtle); }
.is-overview .header-history, .is-overview .workspace-menu-toggle { border-radius: 50%; }
.is-overview #save-status[data-state="error"] { width: fit-content; max-width: 100%; margin: .5rem 0 0 auto; padding: .5rem .875rem; border-radius: 1rem; background: var(--surface-card); box-shadow: 0 0 0 1px var(--border-subtle); pointer-events: auto; }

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
</style>
