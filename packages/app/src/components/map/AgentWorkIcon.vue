<!-- Compact agent icon badge for an actively working agent, with a pulsing Temporal Gold dot. -->
<script setup lang="ts">
import { computed } from 'vue';
import { Bot } from '@lucide/vue';

// agent: the name of the one that works on the task. provider: the AI app it runs on, such as claude-code, when known.
const props = defineProps<{ agent?: string | null; provider?: string | null }>();

type BrandKind = 'chatgpt' | 'claude' | 'gemini' | 'grok' | 'generic';

function brandOf(text: string | null | undefined): BrandKind {
    const raw = (text ?? '').toLowerCase();
    if (/(chatgpt|openai|codex)/.test(raw)) return 'chatgpt';
    if (/(claude|anthropic)/.test(raw)) return 'claude';
    if (/(gemini|antigravity|google)/.test(raw)) return 'gemini';
    if (/(grok|xai)/.test(raw)) return 'grok';
    return 'generic';
}

// An agent can have any name, so its app says more.
const brand = computed(() => brandOf(props.provider || props.agent));
</script>

<template>
  <span
    :data-agent-brand="brand"
    class="relative inline-flex w-5 h-5 shrink-0 items-center justify-center rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-300/80 dark:border-amber-500/40 text-amber-700 dark:text-amber-300"
    aria-hidden="true"
  >
    <!-- ChatGPT / OpenAI -->
    <svg v-if="brand === 'chatgpt'" class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
      <path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9 5.98 5.98 0 0 0 4.5 2.01 6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.73-7.07ZM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5ZM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0L4.04 14.04A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.4.68v6.72Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z" />
    </svg>
    <!-- Claude -->
    <svg v-else-if="brand === 'claude'" class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2l2.1 6.7 6.5-2.6-4.2 5.6 5.9 3.8-7 .4 1.3 6.9-4.6-5.2-4.6 5.2 1.3-6.9-7-.4 5.9-3.8-4.2-5.6 6.5 2.6z" />
    </svg>
    <!-- Gemini -->
    <svg v-else-if="brand === 'gemini'" class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10Z" />
    </svg>
    <!-- Grok -->
    <svg v-else-if="brand === 'grok'" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
      <path d="M4 20L20 4M6 6l12 12" />
    </svg>
    <!-- Generic AI agent -->
    <Bot v-else class="w-3.5 h-3.5" />
    <span class="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-card motion-safe:animate-pulse" />
  </span>
</template>
