<!-- Confirm dialog for state.ui.confirm (close goal tab, delete branch, ...), and problems that stay until they are closed. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { confirmAccept, confirmCancel, state } from '../../app/store.ts';
import type { ConfirmRequest } from '../../app/store.ts';

// Keep the last request's text while the dialog animates out.
const shown = ref<ConfirmRequest | null>(null);
watch(() => state.ui.confirm, request => { if (request) shown.value = request; }, { immediate: true });

const visible = computed({
    get: () => state.ui.confirm !== null,
    set: value => { if (!value && state.ui.confirm) confirmCancel(); },
});
</script>

<template>
  <Dialog
    v-model:visible="visible"
    modal
    :closable="false"
    :draggable="false"
    dismissable-mask
    :style="{ width: '24rem' }"
    :breakpoints="{ '480px': 'calc(100vw - 2rem)' }"
    aria-labelledby="modal-title"
    aria-describedby="modal-message"
    class="app-confirm"
  >
    <template #container>
      <div class="p-5">
        <h3 id="modal-title" class="text-sm font-semibold text-ink">{{ shown?.title ?? 'Confirm Action' }}</h3>
        <p id="modal-message" class="mt-2 text-xs text-muted leading-relaxed break-words">{{ shown?.message ?? 'Are you sure you want to continue?' }}</p>
        <div class="mt-5 flex items-center justify-end gap-2">
          <Button v-if="!shown?.notice" id="modal-cancel" label="Cancel" text severity="secondary" size="small" @click="confirmCancel" />
          <Button id="modal-confirm" :label="shown?.confirmLabel ?? 'Confirm'" :severity="shown?.danger === false ? undefined : 'danger'" size="small" autofocus @click="confirmAccept" />
        </div>
      </div>
    </template>
  </Dialog>
</template>
