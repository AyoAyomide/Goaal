<!--
  A small message when a goal someone shared has the same letters as one of yours (gl_kfm).
  It offers new letters for yours. "Keep both" hides it on this device for these two goals.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { findClash } from '../../../../server/src/shared/short-ids.ts';
import { giveGoalNewLetters, state } from '../../app/store.ts';
import { mayKeepCopy, personKey } from '../../local-api.ts';

const KEY = personKey('goal_organogram_kept_clashes');
const read = (): string[] => {
    try { const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
};
const kept = ref(read());
const clash = computed(() => (state.ui.ready ? findClash(state.workspace) : null));
const key = computed(() => clash.value ? [clash.value.mine.tree.id, clash.value.other.tree.id, clash.value.mine.tree.code].join(' ') : '');

function keepBoth(): void {
    kept.value = [...kept.value, key.value].slice(-50);
    if (mayKeepCopy()) try { localStorage.setItem(KEY, JSON.stringify(kept.value)); } catch { /* It shows again next time. */ }
}
</script>

<template>
  <div
    v-if="clash && !kept.includes(key)"
    id="goal-clash"
    role="status"
    class="goal-clash fixed left-1/2 -translate-x-1/2 z-[60] w-[min(24rem,calc(100vw-2rem))] p-3.5 rounded-2xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-lg text-xs text-slate-600 dark:text-neutral-300"
  >
    <p class="break-words"><b class="font-semibold text-slate-900 dark:text-neutral-100">{{ clash.mine.tree.title }}</b> and <b class="font-semibold text-slate-900 dark:text-neutral-100">{{ clash.other.tree.title }}</b> both use <span class="uppercase">{{ clash.mine.tree.shortId }}</span>.</p>
    <p class="mt-1 text-slate-500 dark:text-neutral-400">Change yours? Its old IDs will still find it.</p>
    <div class="mt-2.5 flex justify-end gap-1.5">
      <button type="button" class="px-2.5 py-1.5 rounded-lg font-medium hover:bg-slate-100 dark:hover:bg-neutral-800 transition-colors" @click="keepBoth">Keep both</button>
      <button type="button" class="px-2.5 py-1.5 rounded-lg font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors" @click="giveGoalNewLetters(clash.mine.id)">Change mine</button>
    </div>
  </div>
</template>

<style>
.goal-clash { bottom: calc(6.5rem + env(safe-area-inset-bottom)); }
</style>
