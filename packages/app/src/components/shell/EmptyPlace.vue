<!-- What shows where there are no goals: in place of the map, in the overview, and in an empty folder. -->
<script setup lang="ts">
import Button from 'primevue/button';
import { computed } from 'vue';
import { Plus } from '@lucide/vue';
import { canEdit } from '../../app/access.ts';
import { areGoalsLoaded, openDialog, state } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

const { inFolder = false } = defineProps<{ inFolder?: boolean }>();

// Without an answer from the server, nobody knows whether there are goals. The status changes with every try.
const isLoaded = computed(() => inFolder || state.ui.saveStatus.state === 'saved' || areGoalsLoaded());
const body = computed(() => !isLoaded.value ? 'empty.offline' : !canEdit.value ? 'empty.look' : inFolder ? 'empty.folderBody' : 'empty.body');
</script>

<template>
  <div id="empty-place" class="mx-auto max-w-xs text-center">
    <h3 class="font-display text-lg font-semibold text-ink">{{ t(!isLoaded ? 'empty.notLoaded' : inFolder ? 'empty.folder' : 'empty.title') }}</h3>
    <p class="mt-2 text-[13px] leading-relaxed text-muted">{{ t(body) }}</p>
    <Button v-if="canEdit" id="empty-new-goal" type="button" size="small" class="mt-5" @click="openDialog('templates')">
      <Plus class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('header.newGoal') }}</span>
    </Button>
  </div>
</template>
