<!-- Under a message that is not saved yet: that it is on its way, or why it was not sent and what to do. -->
<script setup lang="ts">
import type { OutgoingPost } from '../../app/chat.ts';
import { t } from '../../i18n/index.ts';

defineProps<{ post: OutgoingPost }>();
defineEmits<{ again: []; edit: [] }>();

const button = 'rounded font-semibold text-emerald-700 dark:text-emerald-300 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500';
</script>

<template>
  <p v-if="post.state === 'failed'" role="alert" class="chat-failed mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
    <span class="text-red-700 dark:text-red-300">{{ t('chat.notSent') }} {{ post.error }}</span>
    <button type="button" :class="button" @click="$emit('again')">{{ t('chat.tryAgain') }}</button>
    <button type="button" :class="button" @click="$emit('edit')">{{ t('chat.edit') }}</button>
  </p>
  <p v-else class="mt-1.5 text-xs text-muted">{{ t('chat.sending') }}</p>
</template>
