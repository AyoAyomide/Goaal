<!-- The mark of a place: a pen for Drafts, in a color of its own when they are of someone else, and a letter in a color of its own for a workspace. -->
<script setup lang="ts">
import { computed } from 'vue';
import { PenLine } from '@lucide/vue';
import type { Place } from '../../app/access.ts';
import { gradientOf } from '../../app/colors.ts';
import { isOwnDrafts } from '../../app/places.ts';

const { place } = defineProps<{ place: Pick<Place, 'id' | 'name' | 'kind' | 'role'> }>();

const letter = computed(() => Array.from(place.name.trim())[0]?.toLocaleUpperCase() ?? '');
</script>

<template>
  <span v-if="isOwnDrafts(place)" class="place-mark is-drafts" aria-hidden="true"><PenLine /></span>
  <span v-else class="place-mark" :style="{ background: gradientOf(place.id) }" aria-hidden="true"><PenLine v-if="place.kind === 'drafts'" /><template v-else>{{ letter }}</template></span>
</template>

<style>
.place-mark { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 1.5rem; height: 1.5rem; border-radius: 30%; font: 700 .75rem/1 var(--font-display); color: #FFFFFF; text-shadow: 0 1px 1px rgba(0, 0, 0, .25); box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset; }
.place-mark.is-drafts { background: var(--surface-subtle); color: var(--ink-primary); text-shadow: none; box-shadow: none; }
.place-mark svg { width: 55%; height: 55%; }
</style>
