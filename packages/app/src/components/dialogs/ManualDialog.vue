<!-- "Manual" dialog: short notes on how to use Goaal. The text lives in app/manual.ts. -->
<script setup lang="ts">
import { computed } from 'vue';
import Dialog from 'primevue/dialog';
import { CircleHelp } from '@lucide/vue';
import { closeDialog, state } from '../../app/store.ts';
import { manualSections } from '../../app/manual.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'manual');
const sections = computed(() => manualSections());

// Split a line into plain text and `code` parts.
function parts(line: string): { text: string; code: boolean }[] {
    return line.split('`').map((text, index) => ({ text, code: index % 2 === 1 })).filter(part => part.text);
}

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    id="manual-modal"
    aria-labelledby="manual-modal-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-1.5rem)] max-w-lg max-h-[88vh]"
    :pt="{ content: { class: 'flex-1 min-h-0 overflow-y-auto' } }"
    :close-button-props="{ id: 'manual-modal-close', 'aria-label': t('manual.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
          <CircleHelp class="w-4 h-4" aria-hidden="true" />
        </div>
        <h2 id="manual-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">{{ t('manual.title') }}</h2>
      </div>
    </template>

    <div class="space-y-4">
      <section
        v-for="section in sections"
        :key="section.id"
        :data-manual-section="section.id"
        :aria-labelledby="`manual-${section.id}`"
      >
        <h3 :id="`manual-${section.id}`" class="text-xs font-semibold text-slate-800 dark:text-neutral-100">{{ section.title }}</h3>
        <ul class="mt-1.5 space-y-1 list-disc pl-4 text-xs leading-relaxed text-slate-600 dark:text-neutral-300">
          <li v-for="line in section.lines" :key="line">
            <template v-for="(part, index) in parts(line)" :key="index">
              <code v-if="part.code" class="font-mono text-[11px] bg-slate-100 dark:bg-neutral-800 px-1 py-0.5 rounded">{{ part.text }}</code>
              <template v-else>{{ part.text }}</template>
            </template>
          </li>
        </ul>
      </section>
    </div>
  </Dialog>
</template>
