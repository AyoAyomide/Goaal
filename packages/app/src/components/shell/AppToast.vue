<!-- The single app toast (#toast): shows state.ui.toast; the store clears it after 2.2 s. -->
<script setup lang="ts">
import { ref, watch } from 'vue';
import { state } from '../../app/store.ts';

// Keep the last text while the toast fades out.
const message = ref('');
watch(() => state.ui.toast, toast => { if (toast) message.value = toast.message; }, { immediate: true });
</script>

<template>
  <div
    id="toast"
    role="status"
    aria-live="polite"
    class="app-toast fixed left-1/2 -translate-x-1/2 z-[1200] max-w-[calc(100vw-2rem)] bg-slate-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-medium px-4 py-2 rounded-full shadow-lg transition-all duration-200"
    :class="state.ui.toast ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'"
  >{{ message }}</div>
</template>

<style>
.app-toast { bottom: calc(4rem + env(safe-area-inset-bottom)); }
</style>
