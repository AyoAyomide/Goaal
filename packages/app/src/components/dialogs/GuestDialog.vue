<!-- What it means to use Goaal as a guest: when the goals are deleted, how to keep them, and how to delete them now. -->
<script setup lang="ts">
import { computed } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { UserRound } from '@lucide/vue';
import { closeDialog, exportWorkspaceFile, requestConfirm, state } from '../../app/store.ts';
import { deleteDate, deleteOnline, guest } from '../../app/guest.ts';
import { showComputer } from '../../app/start-page.ts';

const visible = computed(() => state.ui.dialog === 'guest');
const date = computed(() => deleteDate('long'));
const privacy = `${import.meta.env.BASE_URL}privacy/`;

function askDelete(): void {
    requestConfirm('Delete your online goals?', 'All of them are deleted from Goaal’s server and from this browser, with their images, chats and history. Goals you shared stop syncing, and the others keep their copy. You can’t undo this. Goals on your computer stay.', () => void deleteOnline(), 'Delete my goals');
}

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    id="guest-modal"
    aria-labelledby="guest-modal-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ id: 'guest-modal-close', 'aria-label': 'Close', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
          <UserRound class="w-4 h-4" aria-hidden="true" />
        </div>
        <h2 id="guest-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">You are a guest</h2>
      </div>
    </template>

    <div class="space-y-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
      <p v-if="date">Your goals are deleted on <strong id="guest-delete-date" class="text-slate-900 dark:text-neutral-50">{{ date }}</strong> if you don’t use Goaal before then. Using it moves this date.</p>
      <p>Only this browser can open them. If you clear its data, you lose your goals.</p>
      <p>Your goals are on Goaal’s server, and the people who run it can read them. Don’t put passwords in them. <a id="guest-privacy" :href="privacy" target="_blank" rel="noopener" class="font-medium text-indigo-600 dark:text-indigo-300 underline">Privacy</a></p>
      <p>You can’t sign in yet. To be safe, download a copy. You can import it later in Settings, here or in Goaal on your computer.</p>
      <div class="border-t border-slate-200 dark:border-neutral-700 pt-3">
        <Button id="guest-delete" type="button" label="Delete my goals now" severity="danger" text size="small" class="-ml-2" :loading="guest.deleting" @click="askDelete()" />
        <p v-if="guest.error" role="alert" class="mt-1 text-red-600 dark:text-red-400">{{ guest.error }}</p>
      </div>
    </div>

    <template #footer>
      <div class="w-full flex flex-wrap items-center justify-between gap-2">
        <Button id="guest-computer" type="button" label="Get Goaal for a computer" severity="secondary" text size="small" title="How to install Goaal on your computer. Your online goals stay." @click="closeDialog(); showComputer()" />
        <Button id="guest-download" type="button" label="Download a copy" size="small" @click="exportWorkspaceFile()" />
      </div>
    </template>
  </Dialog>
</template>
