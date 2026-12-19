<!-- Hosted site only: what someone sees at goaal.app before Goaal is on their computer. Written for
     people who don't code, so it explains each step. LocalConnect.vue shows it and replaces it
     as soon as Goaal answers. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Button from 'primevue/button';
import { Check, Copy, ListChecks, Lock, Sparkles, TrendingUp } from '@lucide/vue';
import { blocksLocalApps, detectPlatform, firstInstallCommand, startCommand } from '../../app/local-connect.ts';

const platform = detectPlatform();
const computer = platform !== 'mobile';
const safari = blocksLocalApps();
const command = firstInstallCommand(platform);
const start = startCommand();
const baseUrl = import.meta.env.BASE_URL;
const EXTENSION_URL = 'https://github.com/AyoAyomide/Goaal/releases/latest/download/goaal.mcpb';

const copied = ref('');
async function copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); copied.value = text; setTimeout(() => { if (copied.value === text) copied.value = ''; }, 2000); }
    catch { /* the command stays visible to select by hand */ }
}

const opening = computed(() => ({
    mac: { app: 'Terminal', how: 'Press Command and Space together, type Terminal, then press Return.', paste: 'Press Command and V to paste, then press Return.' },
    windows: { app: 'PowerShell', how: 'Click Start, type PowerShell, then press Enter.', paste: 'Press Ctrl and V to paste, then press Enter.' },
    linux: { app: 'your terminal', how: 'Find it in your list of apps.', paste: 'Press Ctrl, Shift and V to paste, then press Enter.' },
    mobile: { app: '', how: '', paste: '' },
})[platform]);

const benefits = [
    { icon: ListChecks, title: 'Break it into small steps', text: 'Split a big goal into steps, and those into smaller ones, until each is easy to start.' },
    { icon: TrendingUp, title: 'See how far you’ve come', text: 'Tick off each step and watch the progress bar fill up.' },
    { icon: Sparkles, title: 'Get help from AI, if you like', text: 'Ask an assistant such as Claude to plan a goal with you or keep it up to date.' },
    { icon: Lock, title: 'Keep it private', text: 'Your goals are saved on your own computer. There’s no account to create.' },
];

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
    <div class="mx-auto max-w-4xl px-5 py-6 sm:py-10">
      <p class="flex items-center gap-2.5 text-lg font-semibold text-slate-900 dark:text-neutral-50">
        <img :src="`${baseUrl}icons/icon.svg`" width="36" height="36" alt="" class="rounded-xl">Goaal
      </p>

      <section class="mt-10 sm:mt-14 text-center">
        <h1 id="landing-title" class="mx-auto max-w-2xl text-3xl sm:text-5xl font-bold tracking-tight leading-tight text-slate-900 dark:text-neutral-50">Turn a big goal into small steps you can see</h1>
        <p class="mx-auto mt-4 max-w-xl text-base sm:text-lg leading-relaxed">Goaal draws your goal as a map. You always know what’s done and what to do next.</p>
        <a href="#get-goaal" class="mt-6 inline-block rounded-xl bg-indigo-600 px-6 py-3 text-base font-semibold text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500">Get Goaal free</a>
        <p class="mt-3 text-sm text-slate-500 dark:text-neutral-400">For Mac, Windows and Linux computers</p>
      </section>

      <!-- An example goal, drawn like the map in the app. -->
      <figure class="mt-10 sm:mt-12">
        <div class="mx-auto max-w-xs rounded-2xl border-2 border-indigo-500 bg-white dark:bg-neutral-800 p-4">
          <p class="text-xs font-semibold text-indigo-600 dark:text-indigo-300">Goal</p>
          <p class="mt-1 font-semibold text-slate-900 dark:text-neutral-50">Move to a new home</p>
          <div class="mt-3 flex items-center gap-2">
            <div class="h-1.5 flex-1 rounded-full bg-slate-200 dark:bg-neutral-700"><div class="h-full w-1/2 rounded-full bg-indigo-500" /></div>
            <span class="text-xs font-medium">50%</span>
          </div>
        </div>
        <div aria-hidden="true" class="mx-auto h-6 w-0.5 bg-indigo-300 dark:bg-indigo-700" />
        <div aria-hidden="true" class="hidden sm:block mx-[16.66%] h-6 border-x-2 border-t-2 rounded-t-xl border-indigo-300 dark:border-indigo-700"><div class="mx-auto h-full w-0.5 bg-indigo-300 dark:bg-indigo-700" /></div>
        <ul class="grid gap-3 sm:grid-cols-3 sm:gap-4">
          <li v-for="part in example" :key="part.title" class="rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-4">
            <p class="font-semibold text-slate-900 dark:text-neutral-50">{{ part.title }}</p>
            <ul class="mt-2 space-y-1.5 text-sm">
              <li v-for="[step, done] in part.steps" :key="step" class="flex items-center gap-2">
                <span class="flex h-4 w-4 shrink-0 items-center justify-center rounded border" :class="done ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-400 dark:border-neutral-500'"><Check v-if="done" class="h-3 w-3" aria-hidden="true" /></span>
                <span>{{ step }}<span class="sr-only">{{ done ? ' (done)' : ' (to do)' }}</span></span>
              </li>
            </ul>
            <div class="mt-3 flex items-center gap-2">
              <div class="h-1.5 flex-1 rounded-full bg-slate-200 dark:bg-neutral-700"><div class="h-full rounded-full bg-indigo-500" :style="{ width: `${part.progress}%` }" /></div>
              <span class="text-xs font-medium">{{ part.progress }}%</span>
            </div>
          </li>
        </ul>
        <figcaption class="mt-3 text-center text-sm text-slate-500 dark:text-neutral-400">An example. Yours could be a trip, a course, a wedding or a new business.</figcaption>
      </figure>

      <section aria-labelledby="landing-benefits" class="mt-14 sm:mt-20">
        <h2 id="landing-benefits" class="text-2xl font-bold text-slate-900 dark:text-neutral-50">What Goaal helps you do</h2>
        <ul class="mt-6 grid gap-x-10 gap-y-7 sm:grid-cols-2">
          <li v-for="benefit in benefits" :key="benefit.title" class="flex gap-3.5">
            <component :is="benefit.icon" class="mt-0.5 h-6 w-6 shrink-0 text-indigo-600 dark:text-indigo-300" aria-hidden="true" />
            <div>
              <h3 class="font-semibold text-slate-900 dark:text-neutral-50">{{ benefit.title }}</h3>
              <p class="mt-1 leading-relaxed">{{ benefit.text }}</p>
            </div>
          </li>
        </ul>
      </section>

      <section id="get-goaal" aria-labelledby="landing-get" class="mt-14 sm:mt-20 scroll-mt-6 rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-5 sm:p-8">
        <template v-if="computer">
          <h2 id="landing-get" class="text-2xl font-bold text-slate-900 dark:text-neutral-50">Get Goaal in three steps</h2>
          <p class="mt-2 leading-relaxed">You don’t need to know how to code. You only do this once.</p>
          <ol class="mt-6 space-y-6">
            <li class="flex gap-4">
              <span aria-hidden="true" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 font-semibold text-white">1</span>
              <div class="min-w-0 flex-1">
                <h3 class="pt-1 font-semibold text-slate-900 dark:text-neutral-50">Open {{ opening.app }}</h3>
                <p class="mt-1 leading-relaxed">It’s an app that’s already on your computer. {{ opening.how }}</p>
              </div>
            </li>
            <li class="flex gap-4">
              <span aria-hidden="true" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 font-semibold text-white">2</span>
              <div class="min-w-0 flex-1">
                <h3 class="pt-1 font-semibold text-slate-900 dark:text-neutral-50">Copy this line and paste it there</h3>
                <p class="mt-1 leading-relaxed">{{ opening.paste }} This downloads Goaal and opens it.</p>
                <code id="landing-install" class="mt-3 block break-all rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2.5 text-sm font-mono text-slate-800 dark:text-neutral-200">{{ command }}</code>
                <Button type="button" class="mt-3" @click="copy(command)">
                  <component :is="copied === command ? Check : Copy" class="h-4 w-4" aria-hidden="true" />
                  <span aria-live="polite">{{ copied === command ? 'Copied' : 'Copy the line' }}</span>
                </Button>
              </div>
            </li>
            <li class="flex gap-4">
              <span aria-hidden="true" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 font-semibold text-white">3</span>
              <div class="min-w-0 flex-1">
                <h3 class="pt-1 font-semibold text-slate-900 dark:text-neutral-50">Start your first goal</h3>
                <p class="mt-1 leading-relaxed">Goaal opens in your web browser by itself.<template v-if="!safari"> If the browser asks to connect to apps or devices on your computer or network, choose Allow, so this site can show your goals.</template></p>
              </div>
            </li>
          </ol>
          <div class="mt-7 border-t border-slate-200 dark:border-neutral-700 pt-5">
            <p class="leading-relaxed"><strong class="font-semibold text-slate-900 dark:text-neutral-50">Already have Goaal?</strong> It isn’t running right now. Paste this into {{ opening.app }} to open it:</p>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <code id="landing-start" class="rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-sm font-mono text-slate-800 dark:text-neutral-200">{{ start }}</code>
              <Button type="button" size="small" severity="secondary" :label="copied === start ? 'Copied' : 'Copy'" @click="copy(start)" />
            </div>
          </div>
        </template>
        <template v-else>
          <h2 id="landing-get" class="text-2xl font-bold text-slate-900 dark:text-neutral-50">Open this page on your computer</h2>
          <p class="mt-2 leading-relaxed">Goaal runs on a Mac, Windows or Linux computer, not on a phone or tablet. Visit <strong class="font-semibold text-slate-900 dark:text-neutral-50">goaal.app</strong> there and follow three short steps.</p>
        </template>
      </section>

      <section aria-labelledby="landing-questions" class="mt-14 sm:mt-20">
        <h2 id="landing-questions" class="text-2xl font-bold text-slate-900 dark:text-neutral-50">Questions</h2>
        <div class="landing-questions mt-4 divide-y divide-slate-200 dark:divide-neutral-700 border-y border-slate-200 dark:border-neutral-700">
          <details>
            <summary>Is it really free?</summary>
            <p>Yes. Goaal is free, and <a href="https://github.com/AyoAyomide/Goaal" target="_blank" rel="noopener">its code is public</a>, so anyone can check what it does.</p>
          </details>
          <details>
            <summary>Who can see my goals?</summary>
            <p>Only you, unless you share a goal or use an AI assistant. If you share a goal, people with its link can open it. If you connect an assistant, it can read the goals in Goaal.</p>
          </details>
          <details>
            <summary>Do I need AI to use it?</summary>
            <p>No. You can add steps and tick them off yourself.</p>
          </details>
          <details>
            <summary>How do I use it with Claude?</summary>
            <p>If you have the Claude app on a Mac or Windows computer, <a :href="EXTENSION_URL">download the Goaal add-on</a>, open the file and choose Install. Then ask Claude something like “Help me plan my move in Goaal”.</p>
          </details>
          <details>
            <summary>How do I remove it?</summary>
            <p>Paste <code class="font-mono text-sm">goaal uninstall</code> into {{ opening.app || 'Terminal, or PowerShell on Windows' }}. Your goals stay on your computer in case you come back.</p>
          </details>
        </div>
      </section>
    </div>
  </main>
</template>

<style>
.landing-questions summary { cursor: pointer; padding: 14px 0; font-weight: 600; }
.landing-questions summary:focus-visible { outline: 2px solid #6366f1; outline-offset: 2px; border-radius: 6px; }
.landing-questions p { padding-bottom: 16px; line-height: 1.6; }
.landing-questions a { text-decoration: underline; text-underline-offset: 2px; }
</style>
