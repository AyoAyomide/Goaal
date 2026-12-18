<!-- "Get the app" dialog (legacy #install-modal-backdrop): how to install Goaal on each platform + offline status. -->
<script setup lang="ts">
import { computed } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { Download } from '@lucide/vue';
import { closeDialog, state } from '../../app/store.ts';
import { installApp, installLabel, pwaStatusText, showInstallButton } from '../../app/pwa.ts';

const visible = computed(() => state.ui.dialog === 'install');
// Public files live under the site's base path (/Goaal/ on the hosted site).
const baseUrl = import.meta.env.BASE_URL;
// The dialog only offers a button when the browser can show its own install prompt.
const canInstall = computed(() => showInstallButton.value && state.pwa.canPrompt);

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    id="install-modal-backdrop"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    aria-labelledby="install-modal-title"
    class="w-[calc(100vw-2rem)] max-w-md max-h-[88vh]"
    :pt="{ header: { class: '!pb-0' }, content: { class: 'overflow-y-auto' } }"
    :close-button-props="{ id: 'install-modal-close', 'aria-label': 'Close installation instructions', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <img :src="`${baseUrl}icons/icon.svg`" width="56" height="56" alt="" class="rounded-2xl shadow-sm">
    </template>

    <h3 id="install-modal-title" class="text-base font-semibold text-slate-900 dark:text-neutral-100">Keep your goals one tap away.</h3>
    <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Add Goaal to your home screen or dock. It opens in its own window and keeps working offline after the first online visit.</p>
    <ol class="mt-4 space-y-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed list-decimal pl-4">
      <li><strong class="text-slate-800 dark:text-neutral-100">iPhone or iPad</strong><br>Open in Safari, tap Share, then Add to Home Screen.</li>
      <li><strong class="text-slate-800 dark:text-neutral-100">Android, or Chrome / Edge on a computer</strong><br>Use the browser menu’s Install app option, or the install icon in the address bar.</li>
      <li><strong class="text-slate-800 dark:text-neutral-100">Mac with Safari</strong><br>Choose File → Add to Dock.</li>
    </ol>
    <p class="mt-4 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">Viewing this inside another app? Open the same address in your regular browser to install. Installing needs HTTPS or localhost, so a plain http:// network address can’t be installed.</p>
    <p id="install-modal-status" role="status" class="mt-3 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">{{ pwaStatusText }}</p>
    <div v-if="canInstall" class="mt-4 flex justify-end">
      <Button type="button" size="small" class="!text-xs !font-semibold !rounded-xl" @click="installApp()">
        <Download class="w-3.5 h-3.5" aria-hidden="true" />
        <span>{{ installLabel }}</span>
      </Button>
    </div>
  </Dialog>
</template>
