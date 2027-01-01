<!-- What someone connected to their own goals, and the command for a new computer. Others don't see them. In the People window
     (`inPlace`) also their apps and the key for agents, and what each may do in the open place (src/app/connections.ts). -->
<script setup lang="ts">
import { computed, onMounted } from 'vue';
import type { Component } from 'vue';
import { Blocks, Copy, KeyRound, Laptop, X } from '@lucide/vue';
import { access } from '../../app/access.ts';
import { account, readComputers, removeComputer } from '../../app/account.ts';
import { agentAccess, endAccess, loginCommand, readAccess, removeApps } from '../../app/agent-access.ts';
import { accessOf, AGENT_KEY, changeConnection, connections, readConnections } from '../../app/connections.ts';
import { openPlace, placeName } from '../../app/places.ts';
import { copyText, requestConfirm } from '../../app/store.ts';
import { person } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';
import AccessMenu from './AccessMenu.vue';

const { inPlace = false } = defineProps<{ inPlace?: boolean }>();
defineEmits<{ open: [isOpen: boolean] }>();
onMounted(() => {
    if (person) void readComputers();
    if (!inPlace) return;
    void readAccess();
    void readConnections();
});

const date = (time: number | string): string => formatDate(time, { day: 'numeric', month: 'short', year: 'numeric' });

// `connection`: what the access belongs to. It stays when a computer or app connects again, and the ID does not.
interface Row { id: string; connection: string; name: string; note: string; icon: Component; remove: () => unknown; body: string }
const rows = computed<Row[]>(() => [
    ...(account.computers ?? []).map(computer => ({
        id: computer.id, connection: computer.device ?? computer.id, name: computer.label, icon: Laptop, note: t('account.used', { since: date(computer.createdAt), used: date(computer.lastUsedAt) }),
        remove: () => removeComputer(computer), body: t('account.removeBody'),
    })),
    ...(inPlace ? agentAccess.apps.filter(app => !app.workspace || app.workspace === connections.place).map(app => ({
        id: app.id, connection: app.connection ?? app.id, name: app.name, icon: Blocks, note: t('account.used', { since: date(app.since), used: date(app.usedAt) }),
        remove: () => removeApps(app), body: t('connected.removeBody'),
    })) : []),
    ...(inPlace && agentAccess.since ? [{
        id: AGENT_KEY, connection: AGENT_KEY, name: t('connected.key'), icon: KeyRound, note: date(agentAccess.since), remove: () => endAccess(), body: t('connected.removeBody'),
    }] : []),
]);

function askRemove({ name, body, remove }: Row): void {
    requestConfirm(t('account.removeTitle', { name }), body, () => void remove(), t('account.remove'));
}
</script>

<template>
  <section v-if="account.computers || inPlace" class="window-panel" :aria-label="t(inPlace ? 'connected.title' : 'account.computers')">
    <h3 v-if="!inPlace" class="text-sm font-semibold text-ink">{{ t('account.computers') }}</h3>
    <p v-if="inPlace && (connections.problem || agentAccess.error)" role="alert" class="mb-2 px-0.5 text-[13px] text-red-600 dark:text-red-400">{{ connections.problem || agentAccess.error }}</p>
    <p v-if="inPlace && rows.length" id="connected-note" class="px-0.5 text-[13px] text-muted">{{ t('connected.note', { name: placeName(openPlace) }) }}</p>
    <p v-else-if="inPlace && !person" id="connected-none" class="px-0.5 text-[13px] text-muted">{{ t('connected.none') }}</p>
    <ul v-if="rows.length" id="computers" class="mb-2 mt-1">
      <li v-for="row in rows" :key="row.id" :data-connection="row.id" :class="['window-row is-in-panel', inPlace && 'has-access']">
        <span class="window-mark is-quiet" aria-hidden="true"><component :is="row.icon" class="h-4 w-4" /></span>
        <div class="min-w-0 flex-1">
          <p class="break-words text-sm font-medium text-ink">{{ row.name }}</p>
          <p class="text-[12.5px] text-muted">{{ row.note }}</p>
        </div>
        <!-- Not before the limits are known: it would show more than it may do. -->
        <AccessMenu
          v-if="inPlace && connections.loaded"
          :access="accessOf(row.connection)"
          :most="access"
          :label="t('people.accessOf', { name: row.name })"
          can-remove
          :busy="connections.busy === row.connection"
          :disabled="Boolean(connections.busy)"
          @change="may => changeConnection(row.connection, may)"
          @remove="askRemove(row)"
          @open="isOpen => $emit('open', isOpen)"
        />
        <button v-else type="button" class="window-icon" :aria-label="`${t('account.remove')}: ${row.name}`" :title="t('account.remove')" @click="askRemove(row)"><X class="h-4 w-4" aria-hidden="true" /></button>
      </li>
    </ul>
    <template v-if="account.computers">
      <p id="computer-note" class="px-0.5 text-[13px] text-muted">{{ t('account.command') }}</p>
      <div class="window-copy mt-2.5">
        <code id="computer-command" dir="ltr" :title="loginCommand">{{ loginCommand }}</code>
        <button id="copy-computer-command" type="button" class="window-icon" :aria-label="t('account.copyCommand')" :title="t('account.copyCommand')" @click="copyText(loginCommand, t('refused.copied'))"><Copy class="h-4 w-4" aria-hidden="true" /></button>
      </div>
    </template>
  </section>
</template>
