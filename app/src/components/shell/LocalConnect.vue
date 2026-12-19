<!-- Hosted site only: covers the app until this computer's goaal app is running, new enough,
     and paired with this browser (src/app/local-connect.ts). Without Goaal, it shows the landing
     page. Never shown on localhost. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { Copy, Check } from '@lucide/vue';
import LandingPage from './LandingPage.vue';
import { connection, detectPlatform, installCommand, pairWithCode, retryNow } from '../../app/local-connect.ts';

const platform = detectPlatform();
const command = computed(() => installCommand(platform));
const code = ref('');
const copied = ref('');
const baseUrl = import.meta.env.BASE_URL;
const shell = platform === 'windows' ? 'PowerShell' : 'Terminal';

async function copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000); }
    catch { /* the command stays visible to select by hand */ }
}

async function pair(): Promise<void> {
    if (code.value.trim() && await pairWithCode(code.value)) code.value = '';
}
</script>

<template>
  <LandingPage v-if="connection.status === 'not-running' || (connection.status !== 'checking' && connection.status !== 'ready' && platform === 'mobile')" />
  <div
    v-else-if="connection.status !== 'ready'"
    id="local-connect"
    role="dialog"
    aria-modal="true"
    aria-labelledby="local-connect-title"
    class="fixed inset-0 z-[1200] flex items-center justify-center bg-slate-50/95 dark:bg-neutral-900/95 p-4 select-text"
  >
    <div class="w-full max-w-md rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-6 shadow-xl">
      <img :src="`${baseUrl}icons/icon.svg`" width="48" height="48" alt="" class="rounded-xl shadow-sm">

      <template v-if="connection.status === 'checking'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Looking for Goaal on this computer…</h2>
      </template>

      <template v-else-if="connection.status === 'update-needed'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Update Goaal to continue</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">This page needs a newer Goaal than the one on this computer ({{ connection.version }}). Run the installer again in {{ shell }} to update; your goals are kept.</p>
        <div class="mt-3 flex items-stretch gap-2">
          <code class="flex-1 min-w-0 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">{{ command }}</code>
          <Button type="button" size="small" severity="secondary" aria-label="Copy update command" @click="copy(command)">
            <Check v-if="copied === command" class="w-3.5 h-3.5" aria-hidden="true" />
            <Copy v-else class="w-3.5 h-3.5" aria-hidden="true" />
          </Button>
        </div>
      </template>

      <template v-else-if="connection.status === 'not-paired'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Pair this browser with Goaal</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Goaal {{ connection.version }} is running. So that only you can use it from this site, run <code class="font-mono text-[11px]">goaal pair</code> in {{ shell }} and enter the code it shows.</p>
        <form class="mt-3 flex gap-2" @submit.prevent="pair">
          <InputText id="local-connect-code" v-model="code" placeholder="Pairing code" aria-label="Pairing code" autocomplete="one-time-code" class="flex-1 !text-sm font-mono uppercase" />
          <Button type="submit" size="small" label="Pair" :loading="connection.pairing" :disabled="!code.trim()" />
        </form>
        <p v-if="connection.pairError" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ connection.pairError }}</p>
        <p class="mt-3 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">Tip: <code class="font-mono">goaal start --hosted</code> opens this page already paired.</p>
      </template>

      <div v-if="connection.status !== 'checking'" class="mt-5 flex justify-end">
        <Button type="button" size="small" severity="secondary" label="Try again" @click="retryNow()" />
      </div>
    </div>
  </div>
</template>
