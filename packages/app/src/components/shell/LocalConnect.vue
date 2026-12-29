<!-- Hosted site only: covers the app until someone starts online as a guest (src/app/guest.ts), or this computer's
     goaal app is running, new enough, and paired with this browser (src/app/local-connect.ts). Never shown on localhost. -->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { Copy, Check, RefreshCw } from '@lucide/vue';
import {
    agentPrompt, blocksLocalApps, chooseComputer, connectedBefore, connection, detectPlatform, firstInstallCommand,
    installCommand, pairWithCode, retryNow,
} from '../../app/local-connect.ts';
import { guest, hasGuest, startAgain, startOnline } from '../../app/guest.ts';
import { exportWorkspaceFile } from '../../app/store.ts';
import { inviteLink, waitingInvite } from '../../app/invite.ts';
import { localOrigin } from '../../local-api.ts';

const platform = detectPlatform();
const command = computed(() => installCommand(platform));
const firstCommand = firstInstallCommand(platform);
const prompt = agentPrompt();
const START_HOSTED = 'goaal start --hosted';
const code = ref('');
const copied = ref('');
const baseUrl = import.meta.env.BASE_URL;
const shell = platform === 'windows' ? 'PowerShell' : 'Terminal';
const safari = blocksLocalApps();
const invite = computed(() => waitingInvite.value && inviteLink(waitingInvite.value));
// Safari may open this address, although this page may not call it.
const localInvite = computed(() => `${localOrigin()}/#join=${waitingInvite.value}`);

const online = computed(() => connection.status === 'welcome' || (guest.allowed && connection.online));
const busy = computed(() => connection.status === 'opening' || connection.status === 'checking');
const returning = hasGuest();
const unused = computed(() => guest.days ? `when nobody uses them for ${guest.days} ${guest.days === 1 ? 'day' : 'days'}` : 'when nobody uses them');

// The two tabs shown while Goaal isn't running (WAI-ARIA tabs pattern).
const tabs = [
    { id: 'new', label: 'New to Goaal' },
    { id: 'installed', label: 'Already installed' },
] as const;
type TabId = typeof tabs[number]['id'];
const tab = ref<TabId>(connectedBefore() ? 'installed' : 'new');

function onTabKey(event: KeyboardEvent, index: number): void {
    const last = tabs.length - 1;
    const next = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tab.value = tabs[next].id;
    void nextTick(() => document.getElementById(`local-connect-tab-${tabs[next].id}`)?.focus());
}

async function copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000); }
    catch { /* the command stays visible to select by hand */ }
}

async function pair(): Promise<void> {
    if (code.value.trim() && await pairWithCode(code.value)) code.value = '';
}
</script>

<template>
  <div
    v-if="connection.status !== 'ready' || guest.ended"
    id="local-connect"
    role="dialog"
    aria-modal="true"
    aria-labelledby="local-connect-title"
    class="fixed inset-0 z-[1200] flex overflow-y-auto bg-slate-50/95 dark:bg-neutral-900/95 p-4 select-text"
  >
    <div class="m-auto w-full max-w-md rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-5 sm:p-6 shadow-xl">
      <img :src="`${baseUrl}icons/icon.svg`" width="48" height="48" alt="" class="rounded-xl shadow-sm">

      <template v-if="guest.ended">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">These goals are not on our server anymore</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Goals of a guest are deleted {{ unused }}. This browser may still have a copy. Download it first if you want to keep it: starting again removes it. You can import it after that.</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <Button id="guest-copy" type="button" size="small" severity="secondary" label="Download my copy" @click="exportWorkspaceFile()" />
          <Button id="guest-again" type="button" size="small" label="Start again" :loading="guest.starting" @click="startAgain()" />
        </div>
        <p v-if="guest.error" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ guest.error }}</p>
      </template>

      <template v-else-if="online">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">{{ returning ? 'Welcome back' : 'Plan your goals with Goaal' }}</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">{{ returning ? 'Your online goals are still here.' : 'Break a big goal into small steps, and tick them off. No account, nothing to install.' }}</p>
        <Button id="start-online" type="button" class="mt-4 w-full" :label="returning ? 'Open my goals' : 'Start now'" :loading="guest.starting" @click="startOnline()" />
        <p v-if="guest.error" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ guest.error }}</p>
        <p class="mt-3 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">Your goals are saved on Goaal’s server, and only this browser can open them. They are deleted {{ unused }}. The people who run the server can read them, so don’t put passwords in them. <a id="start-privacy" :href="`${baseUrl}privacy/`" target="_blank" rel="noopener" class="font-medium text-indigo-600 dark:text-indigo-300 underline">Privacy</a></p>
        <div v-if="platform !== 'mobile'" class="mt-5 border-t border-slate-200 dark:border-neutral-700 pt-4">
          <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Do you want to plan with AI agents, or keep your goals on your own computer?</p>
          <Button id="use-computer" type="button" size="small" severity="secondary" class="mt-2" label="Use Goaal on this computer" @click="chooseComputer()" />
        </div>
      </template>

      <template v-else-if="connection.status === 'opening'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Opening Goaal…</h2>
      </template>

      <template v-else-if="connection.status === 'checking'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Looking for Goaal on this computer…</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">If your browser asks to let this site use apps on your computer, choose Allow.</p>
      </template>

      <template v-else-if="platform === 'mobile'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Open this page on your computer</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Goaal runs on a Mac, Windows, or Linux computer, and your goals are stored there. Visit this page on your computer to install it.</p>
      </template>

      <template v-else-if="connection.status === 'ask'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Open Goaal on this computer</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Your goals are stored by the Goaal app on your computer. Your browser may ask to let this site use apps there: choose Allow.</p>
        <Button id="use-computer" type="button" class="mt-4 w-full" label="Use Goaal on this computer" @click="chooseComputer()" />
      </template>

      <template v-else-if="connection.status === 'not-running' && safari">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Safari can’t open Goaal from this site</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Safari doesn’t let websites reach apps running on your computer, and your goals are stored by the Goaal app there. Open Goaal’s own copy instead by running this in Terminal:</p>
        <code id="local-connect-local" class="mt-3 block rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">goaal start --local</code>
        <p class="mt-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Or use this site in Chrome, Edge, or Firefox. Don’t have Goaal yet? Install and open it with:</p>
        <div class="mt-2 flex items-stretch gap-2">
          <code id="local-connect-install" class="flex-1 min-w-0 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">{{ firstCommand }}</code>
          <Button type="button" size="small" severity="secondary" :aria-label="copied === firstCommand ? 'Copied' : 'Copy install command'" @click="copy(firstCommand)">
            <Check v-if="copied === firstCommand" class="w-3.5 h-3.5" aria-hidden="true" />
            <Copy v-else class="w-3.5 h-3.5" aria-hidden="true" />
          </Button>
        </div>
      </template>

      <template v-else-if="connection.status === 'not-running'">
        <h2 id="local-connect-title" class="mt-4 text-base font-semibold">Goaal isn’t running on this computer</h2>
        <p class="mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">This page keeps no goals itself. It shows the ones stored by the Goaal app on your computer.</p>

        <div role="tablist" aria-label="How to open Goaal" class="mt-4 flex gap-1 rounded-lg bg-slate-100 dark:bg-neutral-900 p-1">
          <button
            v-for="(item, index) in tabs"
            :id="`local-connect-tab-${item.id}`"
            :key="item.id"
            type="button"
            role="tab"
            :aria-selected="tab === item.id"
            :aria-controls="`local-connect-panel-${item.id}`"
            :tabindex="tab === item.id ? 0 : -1"
            class="flex-1 rounded-md px-2 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500"
            :class="tab === item.id
              ? 'bg-white dark:bg-neutral-700 text-slate-900 dark:text-neutral-50 shadow-sm'
              : 'text-slate-600 dark:text-neutral-300 hover:text-slate-900 dark:hover:text-neutral-50'"
            @click="tab = item.id"
            @keydown="onTabKey($event, index)"
          >{{ item.label }}</button>
        </div>

        <div
          v-show="tab === 'new'"
          id="local-connect-panel-new"
          role="tabpanel"
          aria-labelledby="local-connect-tab-new"
          tabindex="0"
          class="mt-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Paste this into {{ shell }} and press Enter. Goaal installs and opens by itself. It needs <a class="font-medium text-indigo-600 dark:text-indigo-300 hover:underline" href="https://nodejs.org" target="_blank" rel="noopener">Node.js</a> 22.13 or newer.</p>
          <div class="mt-2 flex items-stretch gap-2">
            <code id="local-connect-install" class="flex-1 min-w-0 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">{{ firstCommand }}</code>
            <Button type="button" size="small" severity="secondary" :aria-label="copied === firstCommand ? 'Copied' : 'Copy install command'" @click="copy(firstCommand)">
              <Check v-if="copied === firstCommand" class="w-3.5 h-3.5" aria-hidden="true" />
              <Copy v-else class="w-3.5 h-3.5" aria-hidden="true" />
              <span aria-hidden="true">{{ copied === firstCommand ? 'Copied' : 'Copy' }}</span>
            </Button>
          </div>
          <p class="mt-4 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">Or paste this to your AI assistant, such as Claude Code, Cursor, or Codex:</p>
          <div class="mt-1.5 flex items-start gap-2">
            <p id="local-connect-prompt" class="flex-1 min-w-0 break-words text-[11px] leading-relaxed text-slate-600 dark:text-neutral-300">{{ prompt }}</p>
            <button
              type="button"
              class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              :aria-label="copied === prompt ? 'Copied' : 'Copy prompt'"
              @click="copy(prompt)"
            ><span aria-hidden="true">{{ copied === prompt ? 'Copied' : 'Copy' }}</span></button>
          </div>
        </div>

        <div
          v-show="tab === 'installed'"
          id="local-connect-panel-installed"
          role="tabpanel"
          aria-labelledby="local-connect-tab-installed"
          tabindex="0"
          class="mt-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Run this in {{ shell }}:</p>
          <div class="mt-2 flex items-stretch gap-2">
            <code id="local-connect-start" class="flex-1 min-w-0 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">{{ START_HOSTED }}</code>
            <Button type="button" size="small" severity="secondary" :aria-label="copied === START_HOSTED ? 'Copied' : 'Copy start command'" @click="copy(START_HOSTED)">
              <Check v-if="copied === START_HOSTED" class="w-3.5 h-3.5" aria-hidden="true" />
              <Copy v-else class="w-3.5 h-3.5" aria-hidden="true" />
              <span aria-hidden="true">{{ copied === START_HOSTED ? 'Copied' : 'Copy' }}</span>
            </Button>
          </div>
          <p class="mt-3 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">If your browser asks to let this site use apps or devices on your computer or network, choose Allow. Prefer not to? Run <code class="font-mono whitespace-nowrap">goaal start --local</code> to use Goaal without this site.</p>
        </div>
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

      <div v-if="invite && !guest.ended && !online && !busy" id="local-connect-invite" class="mt-4 rounded-lg border border-slate-200 dark:border-neutral-700 p-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
        <p class="font-semibold text-slate-900 dark:text-neutral-50">You were invited to a goal</p>
        <p v-if="platform === 'mobile'" class="mt-1">Copy the invite link and open it on your computer.</p>
        <p v-else-if="safari" class="mt-1">Once Goaal is running, <a :href="localInvite" class="font-semibold text-indigo-600 dark:text-indigo-300 underline">open the invite in Goaal</a>. Or copy the link, and paste it in More &gt; Join shared goal.</p>
        <p v-else class="mt-1">The join form opens as soon as Goaal is connected. If it does not, copy the link and paste it in More &gt; Join shared goal.</p>
        <Button type="button" size="small" severity="secondary" class="mt-2" :label="copied === invite ? 'Copied' : 'Copy invite link'" @click="copy(invite)" />
      </div>

      <p v-if="guest.allowed && !guest.ended && !online && !busy" class="mt-4 text-xs text-slate-600 dark:text-neutral-300">
        <button id="go-online" type="button" class="rounded font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="connection.online = true">Use Goaal online instead</button>, with nothing to install.
      </p>

      <div v-if="!guest.ended && !online && !busy && connection.status !== 'ask' && platform !== 'mobile'" class="mt-5 flex items-center justify-between gap-3">
        <p class="text-[11px] text-slate-500 dark:text-neutral-400 flex items-center gap-1.5">
          <template v-if="connection.status === 'not-running'"><RefreshCw class="w-3 h-3 shrink-0 animate-spin" aria-hidden="true" />Checking again every few seconds.</template>
        </p>
        <Button type="button" size="small" severity="secondary" label="Try again" class="shrink-0" @click="retryNow()" />
      </div>
    </div>
  </div>
</template>
