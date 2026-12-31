<!-- What it means to use Goaal as a guest: when the goals are deleted, how to keep them, and how to delete them now. -->
<script setup lang="ts">
import { computed } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { UserRound } from '@lucide/vue';
import { closeDialog, exportWorkspaceFile, requestConfirm, state } from '../../app/store.ts';
import { deleteDate, deleteOnline, guest } from '../../app/guest.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { showComputer } from '../../app/start-page.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'guest');
const date = computed(() => deleteDate('long'));
const deletedParts = computed(() => {
    const [before = '', after = ''] = t('guest.deletedOn', { date: '\0' }).split('\0');
    return { before, after };
});
const privacy = `${import.meta.env.BASE_URL}privacy/`;

function askDelete(): void {
    requestConfirm(t('guest.deleteConfirmTitle'), t('guest.deleteConfirmBody'), () => void deleteOnline(), t('guest.deleteConfirmAction'));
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
        <h2 id="guest-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">{{ t('guest.title') }}</h2>
      </div>
    </template>

    <div class="space-y-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
      <p v-if="date">{{ deletedParts.before }}<strong id="guest-delete-date" class="text-slate-900 dark:text-neutral-50">{{ date }}</strong>{{ deletedParts.after }}</p>
      <p>{{ t('guest.browserOnly') }}</p>
      <p>{{ t('guest.serverNote') }} <a id="guest-privacy" :href="privacy" target="_blank" rel="noopener" class="font-medium text-indigo-600 dark:text-indigo-300 underline">{{ t('guest.privacy') }}</a></p>
      <div v-if="canSignIn" id="guest-keep" class="border-t border-slate-200 dark:border-neutral-700 pt-3">
        <h3 class="font-semibold text-slate-900 dark:text-neutral-100">{{ t('guest.keepTitle') }}</h3>
        <p>{{ t('guest.keepBody') }}</p>
        <Button id="guest-sign-in" type="button" size="small" class="mt-2" :label="t('signIn.title')" @click="closeDialog(); openSignIn()" />
      </div>
      <div class="border-t border-slate-200 dark:border-neutral-700 pt-3">
        <Button id="guest-delete" type="button" :label="t('guest.deleteNow')" severity="danger" text size="small" class="-ml-2" :loading="guest.deleting" @click="askDelete()" />
        <p v-if="guest.error" role="alert" class="mt-1 text-red-600 dark:text-red-400">{{ guest.error }}</p>
      </div>
    </div>

    <template #footer>
      <div class="w-full flex flex-wrap items-center justify-between gap-2">
        <Button id="guest-computer" type="button" :label="t('guest.getForComputer')" severity="secondary" text size="small" title="How to install Goaal on your computer. Your online goals stay." @click="closeDialog(); showComputer()" />
        <Button id="guest-download" type="button" :label="t('guest.downloadCopy')" size="small" @click="exportWorkspaceFile()" />
      </div>
    </template>
  </Dialog>
</template>
