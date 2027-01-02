<!-- The menu of a goal or a folder: for the cards of the overview, and with a right click on the tab of a goal. -->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import Menu from 'primevue/menu';
import type { MenuItem } from 'primevue/menuitem';
import { Check, Folder as FolderIcon } from '@lucide/vue';
import { canEdit, isOwner } from '../../app/access.ts';
import type { AppTab } from '../../app/model.ts';
import { askMove, hasPlaces } from '../../app/places.ts';
import { askFolder, canCloseTabs, closeTab, moveFolderBy, putInFolder, removeFolder, state } from '../../app/store.ts';
import { person } from '../../local-api.ts';
import type { Folder } from '../../../../server/src/shared/types.ts';
import { t } from '../../i18n/index.ts';

const emit = defineEmits<{ rename: [tabId: string] }>();

const menu = ref<InstanceType<typeof Menu> | null>(null);
const menuOf = ref<{ tab?: AppTab; folder?: Folder }>({});

const items = computed<MenuItem[]>(() => {
    const { tab, folder } = menuOf.value;
    if (folder) return [
        { label: t('folder.rename'), command: () => askFolder({ id: folder.id }) },
        { label: t('folder.left'), disabled: state.workspace.folders?.[0]?.id === folder.id, command: () => moveFolderBy(folder.id, -1) },
        { label: t('folder.right'), disabled: state.workspace.folders?.at(-1)?.id === folder.id, command: () => moveFolderBy(folder.id, 1) },
        ...(isOwner.value ? [{ separator: true }, { label: t('folder.delete'), command: () => removeFolder(folder.id) }] : []),
    ];
    if (!tab) return [];
    const { folders } = state.workspace;
    const isIn = folders?.some(({ id }) => id === tab.folderId);
    return [
        { label: t('goal.rename'), command: () => emit('rename', tab.id) },
        ...(folders ? [{
            label: t('folder.putIn'),
            items: [
                ...(folders.length ? [{ label: t('folder.none'), chosen: !isIn, command: () => { putInFolder(tab.id, null); } }] : []),
                ...folders.map(({ id, name }) => ({ label: name, chosen: tab.folderId === id, isFolder: true, command: () => { putInFolder(tab.id, id); } })),
                { label: t('folder.newIn'), command: () => askFolder({ tabId: tab.id }) },
            ],
        }] : []),
        ...(isOwner.value && (person || canCloseTabs.value) ? [{ separator: true }] : []),
        ...(isOwner.value && person ? [{ label: t('moveGoal.action'), command: () => askMove(tab.id) }] : []),
        ...(canCloseTabs.value ? [{ label: t('goal.delete'), command: () => closeTab(tab.id) }] : []),
    ];
});

// The menu goes back to `target` with the focus. Goaal on a computer and older servers have no menu: the browser shows its own.
function open(event: Event, of: { tab?: AppTab; folder?: Folder }, target = event.currentTarget as HTMLElement): void {
    if (!hasPlaces.value || !canEdit.value) return;
    event.preventDefault();
    menuOf.value = of;
    void nextTick(() => menu.value?.show({ ...event, currentTarget: target } as unknown as Event));
}
defineExpose({ open });
</script>

<template>
  <Menu ref="menu" :model="items" popup class="goal-menu text-xs" :pt="{ item: ({ context }: { context: { item: MenuItem } }) => ({ 'aria-current': context.item.chosen ? 'true' : undefined }) }">
    <template #itemicon="{ item }">
      <Check v-if="item.chosen" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <FolderIcon v-else-if="item.isFolder" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span v-else class="w-3.5 shrink-0" />
    </template>
  </Menu>
</template>

<style>
.goal-menu { max-width: min(18rem, calc(100vw - 1rem)); max-height: 70dvh; overflow-y: auto; }
.goal-menu .p-menu-item-label { overflow-wrap: anywhere; }
</style>
