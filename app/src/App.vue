<!-- App shell: imports every top-level component and binds the global keyboard shortcuts. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import AppHeader from './components/shell/AppHeader.vue';
import AppToast from './components/shell/AppToast.vue';
import AppConfirm from './components/shell/AppConfirm.vue';
import GoalMap from './components/map/GoalMap.vue';
import TemplatesDialog from './components/dialogs/TemplatesDialog.vue';
import DeadlineDialog from './components/dialogs/DeadlineDialog.vue';
import AgentDialog from './components/dialogs/AgentDialog.vue';
import InstallDialog from './components/dialogs/InstallDialog.vue';
import ShareDialog from './components/sharing/ShareDialog.vue';
import JoinDialog from './components/sharing/JoinDialog.vue';
import ChatHistory from './components/chat/ChatHistory.vue';
import LocalConnect from './components/shell/LocalConnect.vue';
import { chat, closeChat } from './app/chat.ts';
import { connection } from './app/local-connect.ts';
import { closeAllNodeDetails, state } from './app/store.ts';

// Escape closes the chat history, then every open task editor (as before), unless a dialog is open: then Escape
// belongs to that dialog (app dialogs, the confirm, or an attachment preview).
function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (state.ui.dialog || state.ui.confirm || state.ui.editingTabId) return;
    if (document.querySelector('.p-dialog, [role="dialog"][aria-modal="true"]')) return;
    if (chat.open) return closeChat();
    if (state.ui.openDetailIds.length) closeAllNodeDetails();
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <!-- Behind the landing page the app is out of reach for the keyboard and screen readers. -->
  <div class="contents" :inert="connection.status !== 'ready'">
    <GoalMap />
    <AppHeader />
    <ChatHistory />
    <TemplatesDialog />
    <DeadlineDialog />
    <AgentDialog />
    <InstallDialog />
    <ShareDialog />
    <JoinDialog />
    <AppConfirm />
    <AppToast />
  </div>
  <LocalConnect />
</template>
