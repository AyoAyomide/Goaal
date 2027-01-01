<!-- The mark of a place: a pen for Drafts, and a letter in a color of its own for a workspace. -->
<script setup lang="ts">
import { computed } from 'vue';
import { PenLine } from '@lucide/vue';
import type { Place } from '../../app/access.ts';

const { place } = defineProps<{ place: Pick<Place, 'id' | 'name' | 'kind'> }>();

const COLORS = [['#34D399', '#047857'], ['#FBBF24', '#C2570C'], ['#7DD3FC', '#0369A1'], ['#C4B5FD', '#6D28D9'], ['#FDA4AF', '#BE123C'], ['#5EEAD4', '#0F766E']] as const;
const letter = computed(() => Array.from(place.name.trim())[0]?.toLocaleUpperCase() ?? '');
const background = computed(() => {
    let sum = 0;
    for (const sign of place.id) sum = (sum * 31 + sign.charCodeAt(0)) >>> 0;
    const [from, to] = COLORS[sum % COLORS.length]!;
    return `linear-gradient(145deg, ${from}, ${to} 78%)`;
});
</script>

<template>
  <span v-if="place.kind === 'drafts'" class="place-mark is-drafts" aria-hidden="true"><PenLine /></span>
  <span v-else class="place-mark" :style="{ background }" aria-hidden="true">{{ letter }}</span>
</template>

<style>
.place-mark { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 1.5rem; height: 1.5rem; border-radius: 30%; font: 700 .75rem/1 var(--font-display); color: #FFFFFF; text-shadow: 0 1px 1px rgba(0, 0, 0, .25); box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset; }
.place-mark.is-drafts { background: var(--surface-subtle); color: var(--ink-primary); text-shadow: none; box-shadow: none; }
.place-mark.is-drafts svg { width: 55%; height: 55%; }
</style>
