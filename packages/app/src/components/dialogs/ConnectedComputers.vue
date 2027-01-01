<!-- The computers that someone connected to their own account, and the command for a new one. Others don't see them. -->
<script setup lang="ts">
import { onMounted } from 'vue';
import { Copy, Laptop, X } from '@lucide/vue';
import { account, readComputers, removeComputer } from '../../app/account.ts';
import type { Computer } from '../../app/account.ts';
import { loginCommand } from '../../app/agent-access.ts';
import { copyText, requestConfirm } from '../../app/store.ts';
import { formatDate, t } from '../../i18n/index.ts';

const { isTitled = true } = defineProps<{ isTitled?: boolean }>();
onMounted(() => void readComputers());

const date = (time: number): string => formatDate(time, { day: 'numeric', month: 'short', year: 'numeric' });

function askRemove(computer: Computer): void {
    requestConfirm(t('account.removeTitle', { name: computer.label }), t('account.removeBody'), () => void removeComputer(computer), t('account.remove'));
}
</script>

<template>
  <section v-if="account.computers" class="window-panel" :aria-label="t('account.computers')">
    <h3 v-if="isTitled" class="text-sm font-semibold text-ink">{{ t('account.computers') }}</h3>
    <ul v-if="account.computers.length" id="computers" class="mb-2 mt-1">
      <li v-for="computer in account.computers" :key="computer.id" class="window-row is-in-panel">
        <span class="window-mark is-quiet" aria-hidden="true"><Laptop class="h-4 w-4" /></span>
        <div class="min-w-0 flex-1">
          <p class="break-words text-sm font-medium text-ink">{{ computer.label }}</p>
          <p class="text-[12.5px] text-muted">{{ t('account.used', { since: date(computer.createdAt), used: date(computer.lastUsedAt) }) }}</p>
        </div>
        <button type="button" class="window-icon" :aria-label="`${t('account.remove')}: ${computer.label}`" :title="t('account.remove')" @click="askRemove(computer)"><X class="h-4 w-4" aria-hidden="true" /></button>
      </li>
    </ul>
    <p id="computer-note" class="px-0.5 text-[13px] text-muted">{{ t('account.command') }}</p>
    <div class="window-copy mt-2.5">
      <code id="computer-command" dir="ltr" :title="loginCommand">{{ loginCommand }}</code>
      <button id="copy-computer-command" type="button" class="window-icon" :aria-label="t('account.copyCommand')" :title="t('account.copyCommand')" @click="copyText(loginCommand, t('refused.copied'))"><Copy class="h-4 w-4" aria-hidden="true" /></button>
    </div>
  </section>
</template>
