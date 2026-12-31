<!-- The name of a new folder, or a new name for one (state.ui.folderDialog). -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { MAX_FOLDER_NAME } from '../../../../server/src/shared/folders.ts';
import { createFolder, renameFolder, state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.folderDialog !== null);
const text = ref('');
// Stays while the dialog fades out.
const isRename = ref(false);

watch(() => state.ui.folderDialog, asked => {
    if (!asked) return;
    isRename.value = Boolean(asked.id);
    text.value = state.workspace.folders?.find(({ id }) => id === asked.id)?.name ?? '';
}, { immediate: true });

function close(): void { state.ui.folderDialog = null; }

function submit(): void {
    const asked = state.ui.folderDialog;
    if (!asked || !text.value.trim()) return;
    if (asked.id) renameFolder(asked.id, text.value);
    else createFolder(text.value, asked.tabId);
    close();
}
</script>

<template>
  <Dialog
    id="folder-dialog"
    aria-labelledby="folder-dialog-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ 'aria-label': t('places.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="value => { if (!value) close(); }"
  >
    <template #header>
      <h2 id="folder-dialog-title" class="text-sm font-semibold text-ink">{{ t(isRename ? 'folder.rename' : 'folder.new') }}</h2>
    </template>
    <form class="space-y-3 text-xs" @submit.prevent="submit">
      <div>
        <label for="folder-name" class="mb-1 block font-medium text-ink">{{ t('folder.name') }}</label>
        <InputText id="folder-name" v-model="text" autofocus autocomplete="off" :maxlength="MAX_FOLDER_NAME" class="w-full" size="small" />
      </div>
      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" size="small" severity="secondary" text :label="t('places.cancel')" @click="close()" />
        <Button id="folder-submit" type="submit" size="small" :label="t(isRename ? 'places.save' : 'places.create')" :disabled="!text.trim()" />
      </div>
    </form>
  </Dialog>
</template>
