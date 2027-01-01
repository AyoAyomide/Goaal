<!-- Hosted site only (goaal.app): covers the app until someone starts online as a guest (src/app/guest.ts) or signs in
     (src/app/sign-in.ts), and says how to use Goaal on a computer (src/app/start-page.ts). Never shown on localhost. -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import Button from 'primevue/button';
import { agentPrompt, card, detectPlatform, goBack, installCommand, showComputer, showOnline, startPage } from '../../app/start-page.ts';
import { guest, startAgain, startOnline } from '../../app/guest.ts';
import { exportWorkspaceFile } from '../../app/store.ts';
import { inviteLink, localInviteLink, shownInvite } from '../../app/invite.ts';
import { allowApp, askingApp, closeConnect, connecting, refuseApp } from '../../app/connect-app.ts';
import { hasPlaces, isOwnDrafts, placeName, places } from '../../app/places.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { inCloud, person } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';

const InviteCard = defineAsyncComponent(() => import('./InviteCard.vue'));
const SignInCard = defineAsyncComponent(() => import('./SignInCard.vue'));
import { websiteLink } from '../../app/website.ts';

const platform = detectPlatform();
const command = installCommand(platform);
const prompt = agentPrompt();
const copied = ref('');
// What the browser did not let us copy. The card then shows it, to select by hand.
const failed = ref('');
const baseUrl = import.meta.env.BASE_URL;
const shell = platform === 'windows' ? 'PowerShell' : 'Terminal';
const invite = computed(() => inviteLink(shownInvite.value));
const unused = computed(() => guest.days ? `for ${guest.days} ${guest.days === 1 ? 'day' : 'days'}` : 'for a while');
// What someone must know before they save goals online. Short: the privacy page has the rest.
const kept = computed(() => `Goals are deleted ${guest.days ? `after ${guest.days} ${guest.days === 1 ? 'day' : 'days'} without use` : 'when nobody uses them'}.`);
// Someone with an invite may have Goaal already, so the command to install it stays closed until they ask.
const asksInstall = ref(false);
const showsInstall = computed(() => platform !== 'mobile' && (card.value === 'computer' || (card.value === 'invite' && asksInstall.value)));

const title = 'mt-6 font-display text-xl font-bold tracking-tight text-balance break-words';
const paragraph = 'mt-2 text-sm text-muted leading-relaxed text-balance';
const small = 'mt-4 text-[11px] text-muted leading-relaxed text-balance';
const alert = 'mt-3 text-[11px] text-red-600 dark:text-red-400';
const actions = 'mt-8 flex flex-col gap-3';
const links = 'mt-8 flex flex-col items-center gap-3 text-xs';
const quiet = 'rounded font-medium text-muted hover:text-emerald-700 dark:hover:text-emerald-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-emerald-500';

async function copy(text: string): Promise<void> {
    failed.value = '';
    try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000); }
    catch { failed.value = text; }
}
</script>

<template>
  <div
    v-if="card"
    id="start-page"
    role="dialog"
    aria-modal="true"
    aria-labelledby="start-page-title"
    class="fixed inset-0 z-[1200] flex overflow-y-auto bg-canvas/95 p-4 select-text"
  >
    <div class="m-auto w-full max-w-md rounded-2xl border border-line bg-card px-6 py-10 sm:px-10 sm:py-12 text-center shadow-xl">
      <img :src="`${baseUrl}icons/icon.svg`" width="48" height="48" alt="" class="mx-auto rounded-xl shadow-sm">

      <SignInCard v-if="card === 'sign-in'" />

      <InviteCard v-else-if="card === 'workspace-invite'" />

      <h2 v-else-if="card === 'opening'" id="start-page-title" :class="title">Opening Goaal…</h2>

      <template v-else-if="card === 'online' || card === 'join'">
        <h2 id="start-page-title" :class="title">{{ card === 'join' ? 'You were invited to a goal' : 'Plan your goals with Goaal' }}</h2>
        <p :class="paragraph">{{ card === 'join' ? 'Plan it together.' : 'Every goal starts with a task.' }}</p>
        <div :class="actions"><Button id="start-online" type="button" class="w-full" :label="card === 'join' ? 'Join the goal' : 'Start now'" :loading="guest.starting" @click="startOnline()" /></div>
        <p v-if="guest.error" role="alert" :class="alert">{{ guest.error }}</p>
        <p :class="small">No account needed. {{ kept }}</p>
        <div :class="links">
          <button v-if="card === 'online' && platform !== 'mobile'" id="show-computer" type="button" :class="quiet" @click="showComputer()">Install on your computer</button>
          <template v-if="websiteLink()">
            <a id="start-privacy" :href="websiteLink('privacy/')" target="_blank" rel="noopener" :class="quiet">Privacy</a>
            <a :href="websiteLink('terms/')" target="_blank" rel="noopener" :class="quiet">Terms</a>
          </template>
        </div>
      </template>

      <template v-else-if="card === 'ended'">
        <h2 id="start-page-title" :class="title">Your goals were deleted</h2>
        <p :class="paragraph">Nobody used them {{ unused }}. This browser still has a copy, until you start again.</p>
        <div :class="actions">
          <Button id="guest-copy" type="button" class="w-full" severity="secondary" label="Download my copy" @click="exportWorkspaceFile()" />
          <Button id="guest-again" type="button" class="w-full" label="Start again" :loading="guest.starting" @click="startAgain()" />
        </div>
        <p v-if="guest.error" role="alert" :class="alert">{{ guest.error }}</p>
      </template>

      <template v-else-if="card === 'connect'">
        <template v-if="connecting.answered">
          <h2 id="start-page-title" :class="title">{{ connecting.answered === 'allowed' ? 'The app has access' : 'The app has no access' }}</h2>
          <p :class="paragraph">Go back to the app. You can close this page.</p>
          <div :class="actions"><Button id="connect-close" type="button" class="w-full" severity="secondary" label="Open Goaal" @click="closeConnect()" /></div>
        </template>
        <template v-else-if="askingApp.app">
          <h2 id="start-page-title" :class="title">Connect “{{ askingApp.app.name }}” to your goals?</h2>
          <p :class="paragraph">It can read and change your goals.</p>
          <!-- An app picks its own name, so this line says who really asks. -->
          <p v-if="askingApp.app.host" id="connect-host" :class="paragraph">Asked by <strong class="break-all">{{ askingApp.app.host }}</strong>. Only go on if you trust this site.</p>
          <p v-else id="connect-host" :class="paragraph">Asked by <strong>a program on this computer</strong>.</p>
          <p v-if="person" id="connect-account" :class="paragraph">{{ t('connect.as', { email: person.email }) }}</p>
          <div v-if="person && hasPlaces && places.list.length > 1" class="mt-4 text-start">
            <label for="connect-place" class="mb-1 block text-xs font-medium text-ink">{{ t('connect.place') }}</label>
            <select id="connect-place" v-model="connecting.place" class="w-full rounded-xl border border-line bg-subtle px-3 py-2 text-sm text-ink focus:border-emerald-500 focus:outline-none" :disabled="connecting.busy">
              <option v-for="place in places.list" :key="place.id" :value="isOwnDrafts(place) ? '' : place.id">{{ placeName(place) }}</option>
            </select>
          </div>
          <div :class="actions">
            <Button v-if="inCloud" id="connect-allow" type="button" class="w-full" label="Allow" :loading="connecting.busy" @click="allowApp()" />
            <Button v-else-if="guest.allowed" id="connect-start" type="button" class="w-full" label="Continue without an account" :loading="guest.starting" @click="startOnline()" />
            <Button v-if="canSignIn && !inCloud" id="connect-sign-in" type="button" class="w-full" severity="secondary" :label="t('signIn.title')" :disabled="guest.starting" @click="openSignIn()" />
            <Button id="connect-refuse" type="button" class="w-full" severity="secondary" label="Don’t allow" :disabled="connecting.busy || guest.starting" @click="refuseApp(askingApp.app)" />
          </div>
          <p v-if="connecting.error || guest.error" role="alert" :class="alert">{{ connecting.error || guest.error }}</p>
          <p v-if="inCloud" :class="small">You can remove it later in Settings.</p>
          <p v-else :class="small">You start with an empty board. {{ kept }}</p>
          <div v-if="!inCloud && websiteLink()" :class="links"><a :href="websiteLink('privacy/')" target="_blank" rel="noopener" :class="quiet">Privacy</a></div>
        </template>
        <template v-else>
          <h2 id="start-page-title" :class="title">This app can’t connect</h2>
          <p role="alert" :class="paragraph">{{ askingApp.problem }}</p>
          <div :class="actions"><Button type="button" class="w-full" severity="secondary" label="Open Goaal" @click="closeConnect()" /></div>
        </template>
      </template>

      <template v-else-if="card === 'moved'">
        <h2 id="start-page-title" :class="title">Your goals are on your computer</h2>
        <p :class="paragraph">This site doesn’t show them anymore.</p>
        <div :class="actions"><Button id="open-local" as="a" :href="startPage.local" class="w-full" label="Open my goals" /></div>
        <p :class="small">Didn’t open? Run <code class="font-mono whitespace-nowrap">goaal start</code> in {{ shell }}.</p>
      </template>

      <template v-else-if="card === 'invite'">
        <h2 id="start-page-title" :class="title">You were invited to a goal</h2>
        <p v-if="platform === 'mobile'" :class="paragraph">This goal opens on a computer. Copy the link and open it there.</p>
        <p v-else :class="paragraph">This goal opens in Goaal on your computer. Start Goaal there first.</p>
        <div :class="actions">
          <Button v-if="platform !== 'mobile'" id="open-invite" as="a" :href="localInviteLink(shownInvite)" target="_blank" rel="noopener" class="w-full" label="Open the invite in Goaal" />
          <Button id="copy-invite" type="button" class="w-full" severity="secondary" :label="copied === invite ? 'Copied' : 'Copy invite link'" @click="copy(invite)" />
        </div>
      </template>

      <template v-else-if="platform === 'mobile'">
        <h2 id="start-page-title" :class="title">Open this page on your computer</h2>
        <p :class="paragraph">You can install Goaal on a Mac, Windows or Linux computer.</p>
      </template>

      <template v-else>
        <h2 id="start-page-title" :class="title">Goaal on your computer</h2>
        <p :class="paragraph">Your goals stay on your computer.</p>
      </template>

      <button v-if="card === 'invite' && platform !== 'mobile'" id="show-install" type="button" :class="[quiet, 'mt-8 text-xs']" :aria-expanded="asksInstall" aria-controls="start-install" @click="asksInstall = !asksInstall">I don’t have Goaal yet</button>
      <div v-if="showsInstall" id="start-install" :class="card === 'invite' ? 'mt-4' : 'mt-8'">
        <code id="install-command" tabindex="0" aria-label="Install command" class="block overflow-x-auto whitespace-nowrap rounded-lg bg-subtle px-3 py-2.5 text-left text-[11px] font-mono outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">{{ command }}</code>
        <Button id="copy-command" type="button" class="mt-3 w-full" :severity="card === 'invite' ? 'secondary' : undefined" :label="copied === command ? 'Copied' : 'Copy command'" @click="copy(command)" />
        <p :class="small">Paste it in {{ shell }}. It needs <a class="underline" href="https://nodejs.org" target="_blank" rel="noopener">Node.js</a> 22.13 or newer.<template v-if="card === 'computer'"><br>Already installed? Run <code class="font-mono whitespace-nowrap">goaal start</code>.</template></p>
      </div>

      <p v-if="(card === 'invite' && failed === invite) || (card === 'computer' && failed === prompt)" id="copy-by-hand" role="alert" :class="small">Your browser didn’t copy it. Select this text and copy it: <span class="mt-1 block text-ink select-all" :class="card === 'invite' ? 'break-all' : 'break-words'">{{ failed }}</span></p>
      <div v-if="card === 'invite' || card === 'computer' || card === 'moved'" :class="[links, 'empty:hidden']">
        <button v-if="card === 'computer' && platform !== 'mobile'" id="copy-prompt" type="button" :class="quiet" :title="prompt" @click="copy(prompt)">{{ copied === prompt ? 'Copied. Paste it to your AI assistant' : 'Let my AI assistant install it' }}</button>
        <button v-if="inCloud" id="go-back" type="button" :class="quiet" @click="goBack()">Back to my online goals</button>
        <button v-else-if="guest.allowed" id="go-online" type="button" :class="quiet" @click="goBack(); showOnline()">Use Goaal online instead</button>
      </div>
      <p v-if="canSignIn && (card === 'ended' || (!inCloud && ['online', 'join', 'computer', 'moved', 'invite'].includes(card)))" :class="small">
        {{ t('signIn.haveAccount') }} <button id="start-sign-in" type="button" :class="quiet" @click="openSignIn()">{{ t('signIn.title') }}</button>
      </p>
    </div>
  </div>
</template>
