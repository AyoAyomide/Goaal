<!-- A message that stays until someone closes it (state.ui.notice), such as why the page opened Drafts. -->
<script setup lang="ts">
import { X } from '@lucide/vue';
import { state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';
</script>

<template>
  <div class="pointer-events-none fixed inset-x-3 bottom-20 z-[60] flex justify-center" role="status" aria-live="polite">
    <div v-if="state.ui.notice" id="app-notice" class="pointer-events-auto flex max-w-md items-start gap-2 rounded-xl border border-line bg-card py-2.5 pe-2 ps-4 text-xs leading-relaxed text-ink shadow-lg">
      <p class="min-w-0 break-words py-0.5">{{ state.ui.notice }}</p>
      <button id="app-notice-close" type="button" class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500" :aria-label="t('places.close')" @click="state.ui.notice = null">
        <X class="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
