<!-- The header's sync icon: turning arrows while syncing, a crossed-out cloud when the connection is broken, else nothing. -->
<script setup lang="ts">
import { CloudOff, RefreshCw } from '@lucide/vue';
import { syncState } from '../../app/sharing.ts';
</script>

<template>
  <span
    v-if="syncState"
    id="sync-icon"
    role="img"
    class="sync-icon shrink-0"
    :class="{ 'is-syncing': syncState.state === 'syncing' }"
    :data-sync="syncState.state"
    :aria-label="syncState.title"
    :title="syncState.title"
  >
    <RefreshCw v-if="syncState.state === 'syncing'" class="w-3.5 h-3.5" aria-hidden="true" />
    <CloudOff v-else class="w-4 h-4" aria-hidden="true" />
  </span>
</template>

<style>
.sync-icon { display: inline-flex; color: var(--ink-muted, #525B56); }
.dark .sync-icon { color: var(--goaal-dark-muted, #A6ADBB); }
/* A quick save is over before the icon shows, so it does not flash on every edit. */
.sync-icon.is-syncing { animation: sync-show 0s 0.4s both; }
.sync-icon.is-syncing svg { animation: sync-turn 1.2s linear infinite; }
@keyframes sync-show { from { visibility: hidden; } to { visibility: visible; } }
@keyframes sync-turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .sync-icon.is-syncing svg { animation: none; } }
</style>
