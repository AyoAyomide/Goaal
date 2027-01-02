<!-- A small picture of a goal map: see goal-preview.ts. -->
<script setup lang="ts">
import { computed } from 'vue';
import { goalPreview } from '../../app/goal-preview.ts';
import type { AppNode } from '../../app/model.ts';

const { tree } = defineProps<{ tree: AppNode }>();
const picture = computed(() => goalPreview(tree));
const stateOf = (progress: number): string => progress === 100 ? 'is-done' : progress > 0 ? 'is-working' : '';
</script>

<template>
  <svg class="goal-preview" :viewBox="picture.viewBox" aria-hidden="true">
    <path v-for="(line, index) in picture.lines" :key="`line-${index}`" :d="line.path" class="preview-line" :class="line.isDone && 'is-done'" />
    <g v-for="(card, index) in picture.cards" :key="index" :transform="`translate(${card.x} ${card.y})`" :class="stateOf(card.progress)">
      <rect class="preview-card" :width="picture.width" :height="picture.height" rx="6" />
      <rect class="preview-text" x="7" y="7.5" width="22" height="3" rx="1.5" />
      <rect class="preview-track" x="7" y="16" :width="picture.width - 14" height="2.5" rx="1.25" />
      <rect v-if="card.progress" class="preview-bar" x="7" y="16" :width="(picture.width - 14) * Math.max(card.progress, 8) / 100" height="2.5" rx="1.25" />
    </g>
  </svg>
</template>

<style>
.goal-preview { display: block; width: 100%; height: 100%; }
.preview-line { fill: none; stroke: var(--connector-color); stroke-width: 1.25; opacity: .55; }
.preview-line.is-done { stroke: var(--state-done-bar); opacity: .9; }
.preview-card { fill: var(--goaal-white); stroke: #D9DCD3; stroke-width: 1; }
.dark .preview-card { fill: #20242F; stroke: rgba(255, 255, 255, .13); }
.is-done > .preview-card { stroke: var(--state-done-border); }
.is-working > .preview-card { stroke: var(--state-working-border); }
.preview-text { fill: var(--ink-primary); opacity: .38; }
.preview-track { fill: var(--ink-primary); opacity: .09; }
.preview-bar { fill: var(--state-working-bar); }
.is-done > .preview-bar { fill: var(--state-done-bar); }
</style>
