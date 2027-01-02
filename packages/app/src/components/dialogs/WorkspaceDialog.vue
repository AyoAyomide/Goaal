<!-- A new workspace, a new name for the open one, or deleting it. Deleting asks for the name, because nothing brings the
     goals back. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { createPlace, deletePlace, openPlace, placeDialog, readPlaces, renamePlace } from '../../app/places.ts';
import { closeDialog, goalTabs, state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'workspace');
const isDelete = computed(() => placeDialog.question === 'delete');
const place = openPlace;
const text = ref('');
const problem = ref('');
const busy = ref(false);
// The page knows the goals of the open workspace better than the list, which can be some minutes old.
const count = computed(() => goalTabs.value.length);
// The texts stay while the dialog fades out.
const shownName = ref('');

watch(visible, open => {
    if (!open) return;
    shownName.value = place.value.name;
    problem.value = '';
    text.value = placeDialog.question === 'rename' ? place.value.name : '';
    if (isDelete.value) void readPlaces();
}, { immediate: true });
watch(() => place.value.name, name => { if (visible.value && name) shownName.value = name; });

const title = computed(() => isDelete.value ? t('places.deleteTitle', { name: shownName.value }) : t(placeDialog.question === 'rename' ? 'places.rename' : 'places.new'));
const action = computed(() => isDelete.value ? t('places.delete') : t(placeDialog.question === 'rename' ? 'places.save' : 'places.create'));
const canGoOn = computed(() => isDelete.value ? text.value.trim() === place.value.name.trim() : Boolean(text.value.trim()));

async function submit(): Promise<void> {
    if (busy.value || !canGoOn.value) return;
    busy.value = true;
    problem.value = '';
    const name = text.value.trim();
    try {
        if (isDelete.value) await deletePlace(place.value.name);
        else if (placeDialog.question === 'rename') await renamePlace(name);
        else await createPlace(name);
        closeDialog();
    } catch (error) { problem.value = (error as Error).message; } finally { busy.value = false; }
}

function onVisible(value: boolean): void { if (!value && !busy.value) closeDialog(); }
</script>

<template>
  <Dialog
    id="workspace-dialog"
    aria-labelledby="workspace-dialog-title"
    :visible="visible"
    modal
    :dismissable-mask="!isDelete"
    :close-on-escape="!state.ui.confirm"
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ 'aria-label': t('places.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <h2 id="workspace-dialog-title" class="min-w-0 break-words text-sm font-semibold text-ink">{{ title }}</h2>
    </template>
    <form class="space-y-3 text-xs leading-relaxed text-muted" @submit.prevent="submit">
      <p v-if="isDelete" id="workspace-delete-body">{{ t('places.deleteBody', { count }) }}</p>
      <div>
        <label for="workspace-name" class="mb-1 block break-words font-medium text-ink">{{ isDelete ? t('places.deleteType', { name: shownName }) : t('places.name') }}</label>
        <InputText id="workspace-name" v-model="text" autofocus autocomplete="off" class="w-full" size="small" :aria-describedby="problem ? 'workspace-problem' : isDelete ? 'workspace-delete-body' : undefined" />
      </div>
      <p v-if="problem" id="workspace-problem" role="alert" class="text-red-600 dark:text-red-400">{{ problem }}</p>
      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" size="small" severity="secondary" text :label="t('places.cancel')" :disabled="busy" @click="closeDialog()" />
        <Button id="workspace-submit" type="submit" size="small" :severity="isDelete ? 'danger' : undefined" :label="action" :disabled="!canGoOn" :loading="busy" />
      </div>
    </form>
  </Dialog>
</template>
