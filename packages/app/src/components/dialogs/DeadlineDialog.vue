<!-- "Goal Deadline" dialog (legacy #deadline-modal-backdrop): edits the deadline of state.ui.deadlineTabId. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { CalendarClock } from '@lucide/vue';
import { clearDeadline, closeDialog, saveDeadline, state } from '../../app/store.ts';
import { deadlinePreview, toDatetimeLocalValue } from '../../app/model.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'deadline');
const tab = computed(() => state.workspace.tabs.find(t => t.id === state.ui.deadlineTabId));
const goalName = computed(() => tab.value?.tree.title ?? 'Active Goal');

const inputValue = ref('');
const preview = computed(() => deadlinePreview(inputValue.value, state.ui.now));

// Prefill from the goal each time the dialog opens (or targets another goal).
watch([visible, () => state.ui.deadlineTabId], ([open]) => {
    if (open) inputValue.value = toDatetimeLocalValue(tab.value?.tree.deadline);
}, { immediate: true });

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    aria-labelledby="deadline-modal-title"
    id="deadline-modal-backdrop"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ id: 'deadline-modal-close', 'aria-label': 'Close deadline editor', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
          <CalendarClock class="w-4 h-4" aria-hidden="true" />
        </div>
        <div class="min-w-0">
          <h3 id="deadline-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">{{ t('deadline.title') }}</h3>
          <p id="deadline-modal-goal-name" class="text-[11px] text-slate-500 dark:text-neutral-400 truncate max-w-[220px]">{{ goalName }}</p>
        </div>
      </div>
    </template>

    <form class="space-y-3" @submit.prevent="saveDeadline(inputValue)">
      <div>
        <label for="deadline-input" class="block text-xs font-medium text-slate-700 dark:text-neutral-200 mb-1">{{ t('deadline.target') }}</label>
        <input
          id="deadline-input"
          v-model="inputValue"
          type="datetime-local"
          class="w-full text-xs bg-slate-50 dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 rounded-xl px-3 py-2 text-slate-800 dark:text-neutral-100 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-500 dark:[color-scheme:dark]"
        >
      </div>
      <div id="deadline-live-preview" :class="preview.className" aria-live="polite">{{ preview.text }}</div>
    </form>

    <template #footer>
      <div class="w-full flex items-center justify-between gap-2">
        <Button id="deadline-clear" type="button" :label="t('deadline.clear')" severity="danger" text size="small" @click="clearDeadline()" />
        <div class="flex items-center gap-2">
          <Button id="deadline-cancel" type="button" :label="t('deadline.cancel')" severity="secondary" text size="small" @click="closeDialog()" />
          <Button id="deadline-save" type="button" :label="t('deadline.save')" size="small" @click="saveDeadline(inputValue)" />
        </div>
      </div>
    </template>
  </Dialog>
</template>
