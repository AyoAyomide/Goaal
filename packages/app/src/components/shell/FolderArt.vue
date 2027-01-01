<!-- A folder with a few of its goals looking out. It opens a little when someone points at it. -->
<script setup lang="ts">
import type { AppTab } from '../../app/model.ts';
import GoalPreview from './GoalPreview.vue';

defineProps<{ goals: AppTab[]; count?: number }>();
</script>

<template>
  <div class="folder-art" aria-hidden="true">
    <span class="folder-tab" />
    <span class="folder-back" />
    <span v-for="(goal, index) in goals.slice(0, 3).reverse()" :key="goal.id" class="folder-sheet" :class="`is-${Math.min(goals.length, 3) - index}`">
      <GoalPreview :tree="goal.tree" />
    </span>
    <span class="folder-front"><span v-if="count" class="folder-count">{{ count }}</span></span>
  </div>
</template>

<style>
.folder-art { --folder-back: #9CCBB4; --folder-front: linear-gradient(168deg, #E0F1E8 0%, #BFE0CF 100%); --folder-edge: rgba(255, 255, 255, .85); --folder-ink: #0B5A42; position: relative; width: 100%; aspect-ratio: 16 / 11; perspective: 700px; }
.dark .folder-art { --folder-back: #17372D; --folder-front: linear-gradient(168deg, #2C5E4D 0%, #1A3D32 100%); --folder-edge: rgba(190, 255, 226, .22); --folder-ink: #B5F0D6; }
.folder-art > span { position: absolute; display: block; }
.folder-tab { top: 3%; inset-inline-start: 0; width: 40%; height: 24%; border-radius: 14px 14px 0 0; background: var(--folder-back); }
.folder-back { inset: 12% 0 0; border-radius: 16px; border-start-start-radius: 0; background: var(--folder-back); }
.folder-sheet { top: 7%; left: 8%; right: 8%; height: 72%; padding: 2px; border-radius: 10px; background: var(--preview-canvas); box-shadow: 0 1px 0 rgba(255, 255, 255, .06) inset, 0 6px 14px -6px rgba(10, 30, 22, .4); transition: transform var(--duration-base) var(--ease-out); }
.folder-sheet.is-1 { transform: translateY(5%); }
.folder-sheet.is-2 { transform: translate(-3%, 1%) rotate(-3deg); }
.folder-sheet.is-3 { transform: translate(3%, -2%) rotate(3.5deg); }
.folder-front { inset: 56% 0 0; border-radius: 14px 14px 16px 16px; background: var(--folder-front); box-shadow: 0 1px 0 var(--folder-edge) inset, 0 -8px 18px -10px rgba(6, 30, 21, .45); transform-origin: 50% 100%; transition: transform var(--duration-base) var(--ease-out); }
.folder-count { position: absolute; inset-inline-start: 14px; bottom: 10px; font: 600 13px/1 var(--font-display); color: var(--folder-ink); }
@media (hover: hover) {
    .overview-item:hover .folder-front { transform: rotateX(-16deg); }
    .overview-item:hover .folder-sheet.is-1 { transform: translateY(-3%); }
    .overview-item:hover .folder-sheet.is-2 { transform: translate(-5%, -7%) rotate(-5deg); }
    .overview-item:hover .folder-sheet.is-3 { transform: translate(5%, -10%) rotate(5.5deg); }
}
.overview-item.drop-in .folder-front { transform: rotateX(-24deg); }
</style>
