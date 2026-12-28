<!--
  One line for something that went wrong. A connection problem is a quiet grey line with an icon;
  anything else is a red message.
  `offline` is a shorter text for background checks, which Goaal repeats on its own. After something
  the user did, leave it out: they need to read what went wrong.
-->
<script setup lang="ts">
import { computed } from 'vue';
import Message from 'primevue/message';
import { CloudOff } from '@lucide/vue';
import { isConnectionProblem } from '../../app/connection-problem.ts';

const props = defineProps<{ text: string; offline?: string }>();
const lost = computed(() => isConnectionProblem(props.text));
</script>

<template>
  <div v-if="lost" role="status" class="flex items-center gap-1.5 text-xs text-slate-500 dark:text-neutral-400" data-connection-problem :title="text">
    <CloudOff class="w-3.5 h-3.5 shrink-0" aria-hidden="true" /><span>{{ offline ?? text }}</span>
  </div>
  <Message v-else severity="error" size="small" variant="simple" class="share-error" role="alert">{{ text }}</Message>
</template>
