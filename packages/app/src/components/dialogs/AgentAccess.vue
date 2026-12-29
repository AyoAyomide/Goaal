<!-- Goals online: makes and ends the access of AI agents and the goaal command (src/app/agent-access.ts). A tab of AgentDialog.vue. -->
<script setup lang="ts">
import { computed, onMounted } from 'vue';
import Button from 'primevue/button';
import { agentAccess, agentAddress, agentSettings, claudeCommand, endAccess, loginCommand, makeAccess, readAccess } from '../../app/agent-access.ts';
import { copyInvite } from '../../app/sharing.ts';
import { requestConfirm } from '../../app/store.ts';

const since = computed(() => agentAccess.since && new Date(agentAccess.since).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }));
const texts = computed(() => [
    { id: 'agent-claude', label: 'Claude Code: run this in a terminal', text: claudeCommand(agentAccess.key) },
    { id: 'agent-settings', label: 'Other agents: add this to their MCP settings', text: agentSettings(agentAccess.key) },
    { id: 'agent-login', label: 'The goaal command: run this, then paste the key below', text: loginCommand },
    { id: 'agent-key', label: 'The key', text: agentAccess.key },
]);

function make(): void {
    if (!agentAccess.since) return void makeAccess();
    requestConfirm('Make a new key?', 'Agents and goaal commands with the old key lose access.', () => void makeAccess(), 'Make a new key');
}

onMounted(() => void readAccess());
</script>

<template>
  <div class="space-y-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
    <p>Your AI agents and the <code class="font-mono">goaal</code> command can work on these goals, too. Agents connect to <code id="agent-address" class="font-mono bg-slate-100 dark:bg-neutral-800 px-1.5 py-0.5 rounded">{{ agentAddress }}</code> with a key.</p>
    <template v-if="agentAccess.key">
      <div v-for="item in texts" :key="item.id">
        <div class="flex items-center justify-between gap-2">
          <span class="font-medium text-slate-900 dark:text-neutral-100">{{ item.label }}</span>
          <Button type="button" size="small" severity="secondary" label="Copy" class="!text-[11px] !rounded-lg" @click="copyInvite(item.text, 'Copied')" />
        </div>
        <pre :id="item.id" class="mt-1 font-mono text-[11px] bg-slate-900 text-slate-200 rounded-xl p-3 overflow-x-auto">{{ item.text }}</pre>
      </div>
      <p>The key is shown only now. Anyone who has it can read and change your goals.</p>
    </template>
    <p v-else-if="since">The key works since {{ since }}.</p>
    <p v-if="agentAccess.error" role="alert" class="text-red-600 dark:text-red-400">{{ agentAccess.error }}</p>
    <div v-if="agentAccess.loaded" class="flex flex-wrap gap-2">
      <Button id="agent-make" type="button" size="small" :label="agentAccess.since ? 'Make a new key' : 'Make a key'" :severity="agentAccess.since ? 'secondary' : undefined" :disabled="agentAccess.busy" @click="make()" />
      <Button v-if="agentAccess.since" id="agent-end" type="button" size="small" severity="danger" text label="End access" :disabled="agentAccess.busy" @click="endAccess()" />
    </div>
    <Button v-else-if="agentAccess.error" type="button" size="small" severity="secondary" label="Try again" @click="readAccess()" />
  </div>
</template>
