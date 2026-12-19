<!-- Hosted site only: what someone sees at goaal.app before Goaal is on their computer.
     Kept simple and friendly for non-technical people. LocalConnect.vue replaces it as soon
     as Goaal answers. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Button from 'primevue/button';
import { Check, Copy } from '@lucide/vue';
import { agentPrompt, blocksLocalApps, detectPlatform, firstInstallCommand, startCommand } from '../../app/local-connect.ts';

const platform = detectPlatform();
const computer = platform !== 'mobile';
const safari = blocksLocalApps();
const command = firstInstallCommand(platform);
const start = startCommand();
const prompt = agentPrompt();
const baseUrl = import.meta.env.BASE_URL;
const REPO_URL = 'https://github.com/AyoAyomide/Goaal';

const copied = ref('');
async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        copied.value = text;
        setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000);
    } catch { /* the text stays visible to select by hand */ }
}

const opening = computed(() => ({
    mac: { app: 'Terminal', how: 'Press Command + Space, type Terminal, then Return.', enter: 'Return' },
    windows: { app: 'PowerShell', how: 'Click Start, type PowerShell, then Enter.', enter: 'Enter' },
    linux: { app: 'your terminal', how: 'Open it from your apps menu.', enter: 'Enter' },
    mobile: { app: '', how: '', enter: '' },
})[platform]);

const example = [
    { title: 'Find a place', progress: 100, steps: [['Set a budget', true], ['Visit three homes', true]] },
    { title: 'Pack up', progress: 50, steps: [['Order boxes', true], ['Pack the kitchen', false]] },
    { title: 'Moving day', progress: 0, steps: [['Book a van', false], ['Hand back the keys', false]] },
] as const;
</script>

<template>
  <main
    id="landing"
    tabindex="0"
    aria-labelledby="landing-title"
    class="fixed inset-0 z-[1200] overflow-y-auto outline-none bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-neutral-300 select-text"
  >
    <div class="mx-auto max-w-3xl px-5 py-8 sm:py-12">
      <p class="flex items-center justify-center gap-2.5 text-lg font-semibold text-slate-900 dark:text-neutral-50">
        <img :src="`${baseUrl}icons/icon.svg`" width="32" height="32" alt="" class="rounded-lg">Goaal
      </p>

      <section class="mt-8 sm:mt-10 text-center">
        <h1 id="landing-title" class="mx-auto max-w-xl text-3xl sm:text-5xl font-bold tracking-tight leading-tight text-slate-900 dark:text-neutral-50">Turn a big goal into small steps you can see</h1>
        <p class="mx-auto mt-4 max-w-lg text-base sm:text-lg leading-relaxed">A private goal map that lives on your computer.</p>
        <a href="#get-goaal" class="mt-6 inline-block rounded-xl bg-indigo-600 px-6 py-3 text-base font-semibold text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500">Get Goaal</a>
      </section>

      <!-- Example goal map -->
      <figure class="mt-10">
        <div class="mx-auto max-w-xs rounded-2xl border-2 border-indigo-500 bg-white dark:bg-neutral-800 p-4">
          <p class="text-xs font-semibold text-indigo-600 dark:text-indigo-300">Goal</p>
          <p class="mt-0.5 font-semibold text-slate-900 dark:text-neutral-50">Move to a new home</p>
          <div class="mt-2.5 flex items-center gap-2">
            <div class="h-1.5 flex-1 rounded-full bg-slate-200 dark:bg-neutral-700"><div class="h-full w-1/2 rounded-full bg-indigo-500" /></div>
            <span class="text-xs font-medium">50%</span>
          </div>
        </div>
        <div aria-hidden="true" class="mx-auto h-4 w-0.5 bg-indigo-300 dark:bg-indigo-700" />
        <div aria-hidden="true" class="hidden sm:block mx-[16.66%] h-4 border-x-2 border-t-2 rounded-t-xl border-indigo-300 dark:border-indigo-700"><div class="mx-auto h-full w-0.5 bg-indigo-300 dark:bg-indigo-700" /></div>
        <ul class="grid gap-3 sm:grid-cols-3">
          <li v-for="part in example" :key="part.title" class="rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-3.5">
            <p class="font-semibold text-sm text-slate-900 dark:text-neutral-50">{{ part.title }}</p>
            <ul class="mt-2 space-y-1 text-sm">
              <li v-for="[step, done] in part.steps" :key="step" class="flex items-center gap-2">
                <span class="flex h-4 w-4 shrink-0 items-center justify-center rounded border" :class="done ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-400 dark:border-neutral-500'"><Check v-if="done" class="h-3 w-3" aria-hidden="true" /></span>
                <span>{{ step }}<span class="sr-only">{{ done ? ' (done)' : ' (to do)' }}</span></span>
              </li>
            </ul>
          </li>
        </ul>
      </figure>

      <!-- Install -->
      <section id="get-goaal" aria-labelledby="landing-get" class="mt-12 scroll-mt-6 rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-5 sm:p-7">
        <template v-if="computer">
          <!-- Easiest: paste this prompt to your AI assistant -->
          <h2 id="landing-get" class="text-xl font-bold text-slate-900 dark:text-neutral-50">Paste this prompt to your AI assistant</h2>
          <p id="landing-agent-prompt" class="mt-3 break-words rounded-lg bg-slate-100 dark:bg-neutral-900 px-3.5 py-3 text-sm leading-relaxed text-slate-800 dark:text-neutral-200">{{ prompt }}</p>
          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" size="small" @click="copy(prompt)">
              <component :is="copied === prompt ? Check : Copy" class="h-3.5 w-3.5" aria-hidden="true" />
              <span aria-live="polite">{{ copied === prompt ? 'Copied' : 'Copy prompt' }}</span>
            </Button>
            <span class="text-xs text-slate-500 dark:text-neutral-400">Works with Claude Code, Cursor and Codex</span>
          </div>

          <!-- Manual install -->
          <div class="mt-6 border-t border-slate-200 dark:border-neutral-700 pt-5">
            <h2 class="text-base font-semibold text-slate-900 dark:text-neutral-50">Or install it yourself</h2>
            <ol class="mt-4 space-y-4">
              <li class="flex gap-3.5">
                <span aria-hidden="true" class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white">1</span>
                <div class="min-w-0 flex-1">
                  <h3 class="font-semibold text-slate-900 dark:text-neutral-50">Open {{ opening.app }}</h3>
                  <p class="mt-0.5 text-sm leading-relaxed">{{ opening.how }}</p>
                </div>
              </li>
              <li class="flex gap-3.5">
                <span aria-hidden="true" class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-sm font-semibold text-white">2</span>
                <div class="min-w-0 flex-1">
                  <h3 class="font-semibold text-slate-900 dark:text-neutral-50">Paste this line and press {{ opening.enter }}</h3>
                  <div class="mt-2 flex flex-wrap items-center gap-2">
                    <code id="landing-install" class="w-full min-w-0 sm:w-auto sm:flex-1 break-all rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-slate-800 dark:text-neutral-200">{{ command }}</code>
                    <Button type="button" size="small" severity="secondary" @click="copy(command)">
                      <component :is="copied === command ? Check : Copy" class="h-4 w-4" aria-hidden="true" />
                      <span aria-live="polite">{{ copied === command ? 'Copied' : 'Copy' }}</span>
                    </Button>
                  </div>
                  <p class="mt-1.5 text-xs text-slate-500 dark:text-neutral-400">
                    Goaal installs and opens by itself.<template v-if="!safari"> Click Allow if your browser asks.</template>
                    Already have it? Run <code id="landing-start" class="whitespace-nowrap font-mono text-slate-700 dark:text-neutral-300">{{ start }}</code>
                  </p>
                </div>
              </li>
            </ol>
          </div>
        </template>
        <template v-else>
          <h2 id="landing-get" class="text-xl font-bold text-slate-900 dark:text-neutral-50">Open this page on your computer</h2>
          <p class="mt-1 leading-relaxed">Goaal runs on a Mac, Windows or Linux computer. Visit <strong class="font-semibold text-slate-900 dark:text-neutral-50">goaal.app</strong> there to install it.</p>
        </template>
      </section>

      <footer class="mt-8 pb-4 text-center text-xs text-slate-500 dark:text-neutral-400">
        Free · Mac, Windows &amp; Linux · No account ·
        <a :href="REPO_URL" target="_blank" rel="noopener" class="underline underline-offset-2">GitHub</a> ·
        Remove with <code class="font-mono">goaal uninstall</code>
      </footer>
    </div>
  </main>
</template>
