<!-- What shows in place of the map when there are no goals. -->
<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import { Plus } from '@lucide/vue';
import { canEdit } from '../../app/access.ts';
import { areGoalsLoaded, openDialog, state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

// Without an answer from the server, nobody knows whether there are goals. The status changes with every try.
const isLoaded = computed(() => state.ui.saveStatus.state === 'saved' || areGoalsLoaded());
</script>

<template>
  <main id="empty-place" class="fixed inset-0 flex items-center justify-center overflow-y-auto bg-canvas px-6 pb-10 pt-36 text-center">
    <div class="max-w-xs">
      <h2 class="text-base font-semibold text-ink">{{ t(isLoaded ? 'empty.title' : 'empty.notLoaded') }}</h2>
      <p class="mt-1.5 text-xs leading-relaxed text-muted">{{ t(!isLoaded ? 'empty.offline' : canEdit ? 'empty.body' : 'empty.look') }}</p>
      <Button v-if="canEdit" id="empty-new-goal" type="button" size="small" class="mt-5" @click="openDialog('templates')">
        <Plus class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('header.newGoal') }}</span>
      </Button>
    </div>
  </main>
</template>
