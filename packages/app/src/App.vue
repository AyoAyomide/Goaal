<!-- App shell: imports every top-level component and binds the global keyboard shortcuts. -->
<script setup lang="ts">
import { defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, watchEffect } from 'vue';
import AppHeader from './components/shell/AppHeader.vue';
import AppToast from './components/shell/AppToast.vue';
import GoalClash from './components/shell/GoalClash.vue';
import GoalMap from './components/map/GoalMap.vue';
import StartPage from './components/shell/StartPage.vue';
import { chat, closeChat } from './app/chat.ts';
import { card } from './app/start-page.ts';
import { pwaBadge } from './app/pwa.ts';
import { closeAllNodeDetails, hasMap, hideOverview, redo, state, undo } from './app/store.ts';
import { access, canEdit, canOnlyAdd } from './app/access.ts';
import { refused } from './app/refused.ts';
import AppNotice from './components/shell/AppNotice.vue';
import EmptyPlace from './components/shell/EmptyPlace.vue';
import PlaceOverview from './components/shell/PlaceOverview.vue';
import { isOverviewShown } from './app/overview.ts';
import { openSearch, taskSearch } from './app/task-search.ts';

// Dialogs and the chat panel are not needed for the first paint, so their code loads in
// separate chunks. Each one is mounted the first time it opens, and then stays mounted,
// so it can still animate out when it closes.
const AppConfirm = defineAsyncComponent(() => import('./components/shell/AppConfirm.vue'));
const TemplatesDialog = defineAsyncComponent(() => import('./components/dialogs/TemplatesDialog.vue'));
const PlaybooksDialog = defineAsyncComponent(() => import('./components/dialogs/PlaybooksDialog.vue'));
const DeadlineDialog = defineAsyncComponent(() => import('./components/dialogs/DeadlineDialog.vue'));
const MoveDialog = defineAsyncComponent(() => import('./components/dialogs/MoveDialog.vue'));
const AgentDialog = defineAsyncComponent(() => import('./components/dialogs/AgentDialog.vue'));
const ManualDialog = defineAsyncComponent(() => import('./components/dialogs/ManualDialog.vue'));
const SettingsDialog = defineAsyncComponent(() => import('./components/dialogs/SettingsDialog.vue'));
const GoalHistoryDialog = defineAsyncComponent(() => import('./components/dialogs/GoalHistoryDialog.vue'));
const GuestDialog = defineAsyncComponent(() => import('./components/dialogs/GuestDialog.vue'));
const AccountDialog = defineAsyncComponent(() => import('./components/dialogs/AccountDialog.vue'));
const WorkspaceDialog = defineAsyncComponent(() => import('./components/dialogs/WorkspaceDialog.vue'));
const FolderDialog = defineAsyncComponent(() => import('./components/dialogs/FolderDialog.vue'));
const MoveGoalDialog = defineAsyncComponent(() => import('./components/dialogs/MoveGoalDialog.vue'));
const PeopleDialog = defineAsyncComponent(() => import('./components/dialogs/PeopleDialog.vue'));
const RefusedDialog = defineAsyncComponent(() => import('./components/dialogs/RefusedDialog.vue'));
const AddOnly = defineAsyncComponent(() => import('./components/shell/AddOnly.vue'));
const ShareDialog = defineAsyncComponent(() => import('./components/sharing/ShareDialog.vue'));
const JoinDialog = defineAsyncComponent(() => import('./components/sharing/JoinDialog.vue'));
const ChatHistory = defineAsyncComponent(() => import('./components/chat/ChatHistory.vue'));
const SearchDialog = defineAsyncComponent(() => import('./components/shell/SearchDialog.vue'));

const opened = reactive({ idle: false, confirm: false, chat: false, search: false, folder: false, refused: false, dialogs: new Set<string>() });
watchEffect(() => {
    if (state.ui.confirm) opened.confirm = true;
    if (chat.open) opened.chat = true;
    if (taskSearch.open) opened.search = true;
    if (state.ui.folderDialog) opened.folder = true;
    if (refused.list.length) opened.refused = true;
    if (state.ui.dialog) opened.dialogs.add(state.ui.dialog);
});
// Once the page is idle, mount the rest too (hidden), so later dialogs open at once and
// their "on open" watchers run just as when every dialog was part of the main bundle.
const mountRest = (): void => { opened.idle = true; };
const shown = (name: string): boolean => opened.idle || opened.dialogs.has(name);

// Cmd/Ctrl+K opens the search, unless another dialog is open. While the search is open,
// SearchDialog handles the key itself (it selects the words).
function onSearchKey(event: KeyboardEvent): boolean {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return false;
    if (event.key.toLowerCase() !== 'k' || taskSearch.open) return false;
    if (openSearch()) event.preventDefault();
    return true;
}

// Cmd/Ctrl+Z undoes, with Shift (or Ctrl+Y) redoes. Task editor fields save as you type, so they
// use this too; other fields (dialogs, goal names) keep the browser's own undo.
function onUndoKey(event: KeyboardEvent): boolean {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return false;
    const key = event.key.toLowerCase();
    const redoing = (key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey);
    if (!redoing && key !== 'z') return false;
    if (card.value || state.ui.dialog || state.ui.folderDialog || state.ui.confirm) return false;
    if (document.querySelector('.p-dialog, [role="dialog"][aria-modal="true"]')) return false;
    const field = event.target instanceof Element ? event.target.closest('input:not([type="checkbox"]), textarea, [contenteditable]') : null;
    if (field && !field.closest('[data-node-details]')) return false;
    // An emptied title is not saved, so only the browser can bring its text back.
    if (field instanceof HTMLTextAreaElement && field.matches('[data-node-title-input]') && !field.value.trim()) return false;
    event.preventDefault();
    if (redoing) redo();
    else undo();
    return true;
}

// Escape closes the chat, then every open task editor (as before), unless a dialog is open: then Escape
// belongs to that dialog (app dialogs, the confirm, or an attachment preview).
function onKeydown(event: KeyboardEvent): void {
    if (onUndoKey(event) || onSearchKey(event)) return;
    if (event.key !== 'Escape' || event.isComposing) return;
    if (state.ui.dialog || state.ui.confirm || state.ui.editingTabId) return;
    if (document.querySelector('.p-dialog, [role="dialog"][aria-modal="true"]')) return;
    if (chat.open) return closeChat();
    if (isOverviewShown.value) {
        // An open menu closes first.
        if (event.defaultPrevented || !hasMap.value || document.querySelector('.p-menu-overlay')) return;
        hideOverview();
        // The button is hidden while the overview is open.
        void nextTick(() => document.getElementById('btn-places')?.focus());
        return;
    }
    if (state.ui.openDetailIds.length) closeAllNodeDetails();
}

onMounted(() => {
    document.addEventListener('keydown', onKeydown);
    // Wait a few seconds first, so these downloads never compete with the first paint.
    setTimeout(() => {
        if ('requestIdleCallback' in window) requestIdleCallback(mountRest, { timeout: 2000 });
        else mountRest();
    }, 3000);
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <!-- Behind the start page the app is out of reach for the keyboard and screen readers. -->
  <div class="contents" :inert="Boolean(card)">
    <!-- The overview covers the map, which keeps its place and zoom. -->
    <div class="contents" :inert="isOverviewShown">
      <main v-if="canOnlyAdd && !access.gone" class="fixed inset-0 overflow-y-auto bg-canvas px-4 pb-10 pt-36">
        <AddOnly v-if="!isOverviewShown" class="mx-auto" />
      </main>
      <main v-else-if="state.ui.ready && !hasMap" class="fixed inset-0 flex items-center justify-center overflow-y-auto bg-canvas px-6 pb-10 pt-36">
        <EmptyPlace v-if="!isOverviewShown" />
      </main>
      <GoalMap v-else />
    </div>
    <PlaceOverview />
    <AppHeader />
    <ChatHistory v-if="opened.idle || opened.chat" />
    <TemplatesDialog v-if="shown('templates')" />
    <PlaybooksDialog v-if="shown('playbooks')" />
    <DeadlineDialog v-if="shown('deadline')" />
    <MoveDialog v-if="shown('move')" />
    <AgentDialog v-if="shown('agent')" />
    <!-- The offline status stays in the page while the agent console is closed (tests read it). -->
    <span v-if="state.ui.dialog !== 'agent'" id="pwa-status-badge" hidden :title="pwaBadge.title">{{ pwaBadge.text }}</span>
    <ManualDialog v-if="shown('manual')" />
    <SettingsDialog v-if="shown('settings')" />
    <GoalHistoryDialog v-if="state.ui.dialog === 'history'" />
    <GuestDialog v-if="state.ui.dialog === 'guest' || opened.dialogs.has('guest')" />
    <AccountDialog v-if="state.ui.dialog === 'account' || opened.dialogs.has('account')" />
    <ShareDialog v-if="shown('share')" />
    <JoinDialog v-if="shown('join')" />
    <SearchDialog v-if="opened.idle || opened.search" />
    <WorkspaceDialog v-if="state.ui.dialog === 'workspace' || opened.dialogs.has('workspace')" />
    <MoveGoalDialog v-if="state.ui.dialog === 'move-goal' || opened.dialogs.has('move-goal')" />
    <PeopleDialog v-if="state.ui.dialog === 'people' || opened.dialogs.has('people')" />
    <FolderDialog v-if="state.ui.folderDialog || opened.folder" />
    <RefusedDialog v-if="refused.list.length || opened.refused" />
    <AppConfirm v-if="opened.idle || opened.confirm" />
    <GoalClash v-if="canEdit" />
    <AppNotice />
    <AppToast />
  </div>
  <StartPage />
</template>
