<!-- Hosted site only (goaal.app): covers the app until someone starts online as a guest (src/app/guest.ts) or signs in
     (src/app/sign-in.ts), and says how to use Goaal on a computer (src/app/start-page.ts). Never shown on localhost. -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import Button from 'primevue/button';
import { Check, Copy } from '@lucide/vue';
import { agentPrompt, card, detectPlatform, goBack, installCommand, showComputer, showOnline, startPage } from '../../app/start-page.ts';
import { guest, startAgain, startOnline } from '../../app/guest.ts';
import { exportWorkspaceFile } from '../../app/store.ts';
import { inviteLink, localInviteLink, shownInvite } from '../../app/invite.ts';
import { allowApp, askingApp, closeConnect, connecting, refuseApp } from '../../app/connect-app.ts';
import { account } from '../../app/account.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { inCloud, person } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';

const SignInCard = defineAsyncComponent(() => import('./SignInCard.vue'));

const platform = detectPlatform();
const command = installCommand(platform);
const prompt = agentPrompt();
const copied = ref('');
const baseUrl = import.meta.env.BASE_URL;
const shell = platform === 'windows' ? 'PowerShell' : 'Terminal';
const invite = computed(() => inviteLink(shownInvite.value));
const unused = computed(() => guest.days ? `when nobody uses them for ${guest.days} ${guest.days === 1 ? 'day' : 'days'}` : 'when nobody uses them');
const showsInstall = computed(() => platform !== 'mobile' && (card.value === 'computer' || card.value === 'invite'));

const link = 'font-medium text-indigo-600 dark:text-indigo-300 underline';
const main = 'mt-4 flex w-full items-center justify-center rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-neutral-800';
const paragraph = 'mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed';
const small = 'mt-3 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed';

async function copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000); }
    catch { /* the text stays visible to select by hand */ }
}
</script>

<template>
  <div
    v-if="card"
    id="start-page"
    role="dialog"
    aria-modal="true"
    aria-labelledby="start-page-title"
    class="fixed inset-0 z-[1200] flex overflow-y-auto bg-slate-50/95 dark:bg-neutral-900/95 p-4 select-text"
  >
    <div class="m-auto w-full max-w-md rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-5 sm:p-6 shadow-xl">
      <img :src="`${baseUrl}icons/icon.svg`" width="48" height="48" alt="" class="rounded-xl shadow-sm">

      <SignInCard v-if="card === 'sign-in'" />

      <template v-else-if="card === 'ended'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">These goals are not on our server anymore</h2>
        <p :class="paragraph">Guest goals are deleted {{ unused }}. Download your browser copy first to keep it, because starting again clears it.</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <Button id="guest-copy" type="button" size="small" severity="secondary" label="Download my copy" @click="exportWorkspaceFile()" />
          <Button id="guest-again" type="button" size="small" label="Start again" :loading="guest.starting" @click="startAgain()" />
        </div>
        <p v-if="guest.error" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ guest.error }}</p>
      </template>

      <template v-else-if="card === 'opening'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">Opening Goaal…</h2>
      </template>

      <template v-else-if="card === 'connect'">
        <template v-if="connecting.answered">
          <h2 id="start-page-title" class="mt-4 text-base font-semibold">{{ connecting.answered === 'allowed' ? 'The app has access' : 'The app has no access' }}</h2>
          <p :class="paragraph">Go back to the app. You can close this page.</p>
          <Button id="connect-close" type="button" size="small" severity="secondary" class="mt-4" label="Open Goaal" @click="closeConnect()" />
        </template>
        <template v-else-if="askingApp.app">
          <h2 id="start-page-title" class="mt-4 text-base font-semibold break-words">Connect “{{ askingApp.app.name }}” to your goals?</h2>
          <p :class="paragraph">It can read and change your goals. You can remove it anytime in Settings &gt; MCP / CLI.</p>
          <p v-if="askingApp.app.host" id="connect-host" :class="paragraph">Asked by <strong class="break-all">{{ askingApp.app.host }}</strong>. Make sure you trust this site.</p>
          <p v-else id="connect-host" :class="paragraph">Asked by <strong>a program on this computer</strong>.</p>
          <p v-if="person" id="connect-account" :class="paragraph">{{ t('connect.as', { email: person.email }) }} <template v-if="account.workspaces.length > 1">{{ t('connect.main') }}</template></p>
          <p v-if="!inCloud" :class="paragraph">Starts with a fresh online goal board in this browser.</p>
          <div class="mt-4 flex flex-wrap gap-2">
            <Button v-if="inCloud" id="connect-allow" type="button" size="small" label="Allow" :loading="connecting.busy" @click="allowApp()" />
            <Button v-else-if="guest.allowed" id="connect-start" type="button" size="small" label="Continue without an account" :loading="guest.starting" @click="startOnline()" />
            <Button v-if="canSignIn && !inCloud" id="connect-sign-in" type="button" size="small" severity="secondary" :label="t('signIn.title')" :disabled="guest.starting" @click="openSignIn()" />
            <Button id="connect-refuse" type="button" size="small" severity="secondary" label="Don’t allow" :disabled="connecting.busy || guest.starting" @click="refuseApp(askingApp.app)" />
          </div>
          <p v-if="connecting.error || guest.error" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ connecting.error || guest.error }}</p>
          <p v-if="!inCloud" :class="small">Saved on Goaal’s server for this browser, and deleted {{ unused }}. The server team can read them. <a :href="`${baseUrl}privacy/`" target="_blank" rel="noopener" :class="link">Privacy</a></p>
        </template>
        <template v-else>
          <h2 id="start-page-title" class="mt-4 text-base font-semibold">This app can’t connect</h2>
          <p role="alert" :class="paragraph">{{ askingApp.problem }}</p>
          <Button type="button" size="small" severity="secondary" class="mt-4" label="Open Goaal" @click="closeConnect()" />
        </template>
      </template>

      <template v-else-if="card === 'online' || card === 'join'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">{{ card === 'join' ? 'You were invited to a goal' : 'Plan your goals with Goaal' }}</h2>
        <p v-if="card === 'join'" :class="paragraph">Synced with everyone on this goal. No account or install needed.</p>
        <p v-else :class="paragraph">Map big goals into small steps with your AI agents. No account or install needed.</p>
        <Button id="start-online" type="button" class="mt-4 w-full" :label="card === 'join' ? 'Join the goal' : 'Start now'" :loading="guest.starting" @click="startOnline()" />
        <p v-if="guest.error" role="alert" class="mt-2 text-[11px] text-red-600 dark:text-red-400">{{ guest.error }}</p>
        <p :class="small">Saved on Goaal’s server for this browser, and deleted {{ unused }}. The server team can read them. <a id="start-privacy" :href="`${baseUrl}privacy/`" target="_blank" rel="noopener" :class="link">Privacy</a></p>
        <div v-if="card === 'online' && platform !== 'mobile'" class="mt-5 border-t border-slate-200 dark:border-neutral-700 pt-4">
          <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">Prefer to keep goals on your computer?</p>
          <Button id="show-computer" type="button" size="small" severity="secondary" class="mt-2" label="Get Goaal for this computer" @click="showComputer()" />
        </div>
      </template>

      <template v-else-if="card === 'moved'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">Your goals open on your computer now</h2>
        <p :class="paragraph">Local goals open directly on your computer, not on this site.</p>
        <a id="open-local" :href="startPage.local" :class="main">Open my goals</a>
        <p :class="small">Didn’t open? Run <code class="font-mono whitespace-nowrap">goaal start</code> in {{ shell }}.</p>
      </template>

      <template v-else-if="card === 'invite'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">You were invited to a goal</h2>
        <template v-if="platform === 'mobile'">
          <p :class="paragraph">Shared from local Goaal. Copy the invite link and open it on a computer.</p>
        </template>
        <template v-else>
          <p :class="paragraph">Shared from local Goaal. Start Goaal on your computer first, then open the invite.</p>
          <a id="open-invite" :href="localInviteLink(shownInvite)" target="_blank" rel="noopener" :class="main">Open the invite in Goaal</a>
          <p :class="small">Or paste the link under More &gt; Join shared goal.</p>
        </template>
        <Button id="copy-invite" type="button" size="small" severity="secondary" class="mt-2" :label="copied === invite ? 'Copied' : 'Copy invite link'" @click="copy(invite)" />
      </template>

      <template v-else-if="platform === 'mobile'">
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">Open this page on your computer</h2>
        <p :class="paragraph">Local Goaal runs on macOS, Windows, and Linux. Visit this page on a computer to install it.</p>
      </template>

      <template v-else>
        <h2 id="start-page-title" class="mt-4 text-base font-semibold">Goaal on your computer</h2>
        <p :class="paragraph">Your goals stay on your computer, and your AI agents can work on them.</p>
      </template>

      <div v-if="showsInstall" id="start-install" :class="card === 'invite' && 'mt-5 border-t border-slate-200 dark:border-neutral-700 pt-1'">
        <p class="mt-3 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed"><template v-if="card === 'invite'">Don’t have Goaal yet? </template>Run this in {{ shell }} (needs <a :class="link" href="https://nodejs.org" target="_blank" rel="noopener">Node.js</a> 22.13+):</p>
        <div class="mt-2 flex items-stretch gap-2">
          <code id="install-command" class="flex-1 min-w-0 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-[11px] font-mono">{{ command }}</code>
          <Button type="button" size="small" severity="secondary" :aria-label="copied === command ? 'Copied' : 'Copy install command'" @click="copy(command)">
            <Check v-if="copied === command" class="w-3.5 h-3.5" aria-hidden="true" />
            <Copy v-else class="w-3.5 h-3.5" aria-hidden="true" />
            <span aria-hidden="true">{{ copied === command ? 'Copied' : 'Copy' }}</span>
          </Button>
        </div>
        <template v-if="card === 'computer'">
          <p class="mt-4 text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">Or paste this to your AI assistant, such as Claude Code, Cursor, or Codex:</p>
          <div class="mt-1.5 flex items-start gap-2">
            <p id="install-prompt" class="flex-1 min-w-0 break-words text-[11px] leading-relaxed text-slate-600 dark:text-neutral-300">{{ prompt }}</p>
            <button
              type="button"
              class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              :aria-label="copied === prompt ? 'Copied' : 'Copy prompt'"
              @click="copy(prompt)"
            ><span aria-hidden="true">{{ copied === prompt ? 'Copied' : 'Copy' }}</span></button>
          </div>
          <p :class="small">Already installed? Run <code class="font-mono whitespace-nowrap">goaal start</code>, or open <a id="open-local" :href="startPage.local" :class="link">{{ startPage.local }}</a>.</p>
        </template>
      </div>

      <p v-if="canSignIn && (card === 'ended' || (!inCloud && ['online', 'join', 'computer', 'moved', 'invite'].includes(card)))" class="mt-5 text-xs text-slate-600 dark:text-neutral-300">
        {{ t('signIn.haveAccount') }} <button id="start-sign-in" type="button" class="rounded font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="openSignIn()">{{ t('signIn.title') }}</button>
      </p>

      <p v-if="inCloud && (card === 'invite' || card === 'computer')" class="mt-5 text-xs">
        <button id="go-back" type="button" class="rounded font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="goBack()">Back to my online goals</button>
      </p>
      <p v-else-if="guest.allowed && (card === 'invite' || card === 'computer' || card === 'moved')" class="mt-5 text-xs text-slate-600 dark:text-neutral-300">
        <button id="go-online" type="button" class="rounded font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="goBack(); showOnline()">Use Goaal online instead</button>, with nothing to install.
      </p>
    </div>
  </div>
</template>
