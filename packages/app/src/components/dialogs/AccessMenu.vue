<!-- What a person, computer or app may do in Drafts or a workspace: read, write or both. A button that says it, with a menu to
     change it. `most`: only these can be chosen. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Menu from 'primevue/menu';
import type { MenuItem } from 'primevue/menuitem';
import { Check, ChevronDown, LoaderCircle } from '@lucide/vue';
import { accessText } from '../../app/workspace-invite.ts';
import { t } from '../../i18n/index.ts';

defineOptions({ inheritAttrs: false });
interface Access { read: boolean; write: boolean }
const { access, most = { read: true, write: true }, label, canRemove = false, busy = false, disabled = false } = defineProps<{ access: Access; most?: Access; label: string; canRemove?: boolean; busy?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ change: [access: Access]; remove: []; open: [isOpen: boolean] }>();

const menu = ref<InstanceType<typeof Menu> | null>(null);
const isOpen = ref(false);
function setOpen(value: boolean): void { isOpen.value = value; emit('open', value); }

const items = computed<MenuItem[]>(() => [
    ...([[true, true, 'people.bothNote'], [true, false, 'people.readNote'], [false, true, 'people.writeNote']] as const).filter(([read, write]) => (!read || most.read) && (!write || most.write)).map(([read, write, note]) => {
        const chosen = access.read === read && access.write === write;
        return { label: accessText({ read, write }), note: t(note), chosen, isChoice: true, command: () => { if (!chosen) emit('change', { read, write }); } };
    }),
    ...(canRemove ? [{ separator: true }, { label: t('people.remove'), class: 'is-danger', command: () => emit('remove') }] : []),
]);
const itemRole = ({ context }: { context: { item: MenuItem } }): object => context.item.isChoice ? { role: 'menuitemradio', 'aria-checked': Boolean(context.item.chosen), 'aria-label': `${context.item.label}. ${context.item.note}` } : {};
</script>

<template>
  <button v-bind="$attrs" type="button" class="access-button" aria-haspopup="menu" :aria-expanded="isOpen" :aria-label="`${label}: ${accessText(access)}`" :disabled="disabled" @click="menu?.toggle($event)">
    <span class="truncate">{{ accessText(access) }}</span>
    <LoaderCircle v-if="busy" class="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
    <ChevronDown v-else class="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
  </button>
  <Menu ref="menu" :model="items" popup class="access-menu" :pt="{ item: itemRole }" @show="setOpen(true)" @hide="setOpen(false)">
    <template #item="{ item }">
      <span class="access-choice">
        <span class="min-w-0 flex-1"><span class="block font-medium">{{ item.label }}</span><span v-if="item.note" class="access-note">{{ item.note }}</span></span>
        <Check v-if="item.chosen" class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      </span>
    </template>
  </Menu>
</template>

<style>
.access-button { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; max-width: 100%; height: 34px; padding-inline: 13px 10px; border-radius: 999px; font-size: 12.5px; font-weight: 500; color: var(--ink-primary); background: var(--surface-subtle); transition: background var(--duration-fast); }
.access-button:hover:not(:disabled), .access-button[aria-expanded="true"] { background: color-mix(in srgb, var(--surface-subtle) 88%, var(--ink-primary)); }
.access-button:disabled { opacity: .6; }
.access-button:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.p-menu.access-menu { width: 17.5rem; max-width: calc(100vw - 1rem); margin-block: 6px; padding: 5px; border-radius: 16px; border-color: var(--border-subtle); background: var(--surface-elevated); box-shadow: 0 24px 48px -16px rgba(8, 14, 11, .4); }
.access-menu .p-menu-list { padding: 0; }
.access-menu .p-menu-item-content { border-radius: 11px; }
.access-choice { display: flex; gap: 12px; padding: 9px 11px; font-size: 13px; line-height: 1.35; color: var(--ink-primary); cursor: pointer; }
.access-note { display: block; margin-top: 1px; font-size: 12px; color: var(--ink-muted); }
.access-menu .is-danger .access-choice { color: #DC2626; }
.dark .access-menu .is-danger .access-choice { color: #FCA5A5; }
</style>
