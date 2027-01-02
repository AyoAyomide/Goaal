<!-- "Settings" dialog: dark mode, wheel zoom, the goal's review step, the way to MCP / CLI, and the whole workspace in a file. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Dialog from 'primevue/dialog';
import { ChevronRight, Download, Settings, Upload } from '@lucide/vue';
import { activeTab, closeDialog, exportWorkspaceFile, hasGoal, importWorkspaceFile, isDark, openDialog, state, toggleHideGridDots, toggleReviewStep, toggleTheme, toggleWheelZoom } from '../../app/store.ts';
import { canEdit, isOwner } from '../../app/access.ts';
import { usesReview } from '../../../../server/src/shared/task-state.ts';
import { LOCALE_OPTIONS, locale, setLocale, t, type Locale } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'settings');

function onLanguageChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Locale;
    void setLocale(value);
}

// Turning it off may ask first, so the box shows what is set, not what was clicked.
function onReviewStep(event: Event): void {
    toggleReviewStep();
    (event.target as HTMLInputElement).checked = usesReview(activeTab.value.tree);
}

const importInput = ref<HTMLInputElement | null>(null);

function onImportChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importWorkspaceFile(file);
}

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}

const row = 'w-full flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 cursor-pointer text-left text-xs font-medium text-ink hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500';
const box = 'w-4 h-4 shrink-0 accent-emerald-600';
</script>

<template>
  <Dialog
    id="settings-modal"
    aria-labelledby="settings-modal-title"
    :visible="visible"
    modal
    :close-on-escape="!state.ui.confirm"
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-xs"
    :close-button-props="{ id: 'settings-modal-close', 'aria-label': t('settings.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs shrink-0">
          <Settings class="w-4 h-4" aria-hidden="true" />
        </div>
        <h2 id="settings-modal-title" class="text-sm font-semibold text-ink">{{ t('settings.title') }}</h2>
      </div>
    </template>

    <div class="-mx-2">
      <label :class="row" for="language-select">
        {{ t('settings.language') }}
        <select
          id="language-select"
          :value="locale"
          class="rounded-md border border-line bg-subtle px-2 py-1 text-xs font-normal text-ink focus:outline-none focus:ring-2 focus:ring-emerald-500"
          @change="onLanguageChange"
        >
          <option v-for="option in LOCALE_OPTIONS" :key="option.code" :value="option.code">{{ option.label }}</option>
        </select>
      </label>
      <label :class="row">
        {{ t('settings.darkMode') }}
        <input id="dark-mode" type="checkbox" :class="box" :checked="isDark" @change="toggleTheme">
      </label>
      <label :class="row">
        {{ t('settings.hideGridDots') }}
        <input id="hide-grid-dots" type="checkbox" :class="box" :checked="state.ui.hideGridDots" @change="toggleHideGridDots">
      </label>
      <label :class="row">
        {{ t('settings.zoomWithWheel') }}
        <input type="checkbox" :class="box" :checked="state.ui.wheelZoom" @change="toggleWheelZoom">
      </label>
      <label v-if="hasGoal" :class="row" title="For this goal: finished work waits in Review until you complete it">
        {{ t('settings.allowReview') }}
        <input id="review-step" type="checkbox" :class="box" :checked="usesReview(activeTab.tree)" :disabled="!canEdit" @change="onReviewStep">
      </label>
      <button id="btn-agent-bridge" type="button" :class="row" title="Open the console for agents and commands" @click="openDialog('agent')">
        {{ t('settings.mcpCli') }}
        <ChevronRight class="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
      <button v-if="hasGoal" id="btn-export-workspace" type="button" :class="row" title="Save all your goals to a JSON file" @click="exportWorkspaceFile()">
        {{ t('settings.exportWorkspace') }}
        <Download class="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
      <!-- It replaces all goals, so it also deletes some. -->
      <button v-if="canEdit && isOwner" id="btn-import-workspace" type="button" :class="row" title="Replace all your goals with those in a JSON file" @click="importInput?.click()">
        {{ t('settings.importWorkspace') }}
        <Upload class="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
      <input id="input-import-workspace" ref="importInput" type="file" accept=".json" class="hidden" @change="onImportChange">
    </div>
  </Dialog>
</template>
