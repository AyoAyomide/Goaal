<!-- "Move to…": takes a goal to Drafts or to another workspace where this person may add goals. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { moveGoal, moveTargets, placeName, readPlaces } from '../../app/places.ts';
import { closeDialog, state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'move-goal');
const chosen = ref('');
const problem = ref('');
const busy = ref(false);
const title = ref('');
const target = computed(() => moveTargets.value.find(({ id }) => id === chosen.value));

watch(visible, open => {
    if (!open) return;
    chosen.value = problem.value = '';
    title.value = state.workspace.tabs.find(({ id }) => id === state.ui.movingTabId)?.tree.title ?? '';
    void readPlaces();
}, { immediate: true });

async function submit(): Promise<void> {
    const tabId = state.ui.movingTabId;
    if (busy.value || !tabId || !target.value) return;
    busy.value = true;
    problem.value = '';
    try {
        await moveGoal(tabId, target.value);
        closeDialog();
    } catch (error) { problem.value = (error as Error).message; } finally { busy.value = false; }
}

// Until the server answers, the goal must not change here.
function onVisible(value: boolean): void { if (!value && !busy.value) closeDialog(); }
</script>

<template>
  <Dialog
    id="move-goal-dialog"
    aria-labelledby="move-goal-dialog-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ 'aria-label': t('places.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <h2 id="move-goal-dialog-title" class="min-w-0 break-words text-sm font-semibold text-ink">{{ t('moveGoal.title', { title }) }}</h2>
    </template>
    <form class="space-y-3 text-xs leading-relaxed text-muted" @submit.prevent="submit">
      <p v-if="!moveTargets.length">{{ t('moveGoal.none') }}</p>
      <template v-else>
        <p>{{ t('moveGoal.intro') }}</p>
        <div role="radiogroup" aria-labelledby="move-goal-dialog-title" class="max-h-[40dvh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
          <label v-for="place in moveTargets" :key="place.id" class="flex cursor-pointer items-center gap-2.5 px-3 py-2.5 hover:bg-subtle">
            <input v-model="chosen" type="radio" name="move-to" :value="place.id" :disabled="busy" class="accent-emerald-600">
            <span class="min-w-0 break-words font-medium text-ink">{{ placeName(place) }}</span>
          </label>
        </div>
        <p v-if="target?.role === 'member'" id="move-others" role="status">{{ t('moveGoal.others') }}</p>
      </template>
      <p v-if="problem" role="alert" class="text-red-600 dark:text-red-400">{{ problem }}</p>
      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" size="small" severity="secondary" text :label="t('places.cancel')" :disabled="busy" @click="closeDialog()" />
        <Button id="move-submit" type="submit" size="small" :label="t('moveGoal.now')" :disabled="!target" :loading="busy" />
      </div>
    </form>
  </Dialog>
</template>
