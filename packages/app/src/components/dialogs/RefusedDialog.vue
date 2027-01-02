<!-- Changes that the server does not take anymore (src/app/refused.ts). They stay in this browser until the person says
     what to do with them, so this dialog can't be closed by accident. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { access } from '../../app/access.ts';
import { inlineImages } from '../../app/attachments-view.ts';
import { describeGoal } from '../../app/model.ts';
import { leaveGone } from '../../app/places.ts';
import { dropRefused, refused } from '../../app/refused.ts';
import type { Refused, RefusedReason } from '../../app/refused.ts';
import { card } from '../../app/start-page.ts';
import { copyText, requestConfirm, saveJson } from '../../app/store.ts';
import type { MessageKey } from '../../i18n/index.ts';
import { person } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';

const current = computed(() => refused.list[0]);
const visible = computed(() => Boolean(current.value) && !card.value);
// The text stays while the dialog fades out.
const shown = ref<Refused | null>(null);
const isTaken = ref(false);
watch(current, (item, before) => {
    if (item) shown.value = item;
    if (item?.id !== before?.id) isTaken.value = false;
}, { immediate: true });

const WHY: Record<RefusedReason, MessageKey> = { 'no-write': 'refused.noWrite', 'no-read': 'refused.noRead', 'no-workspace': 'refused.gone', 'gone-goal': 'refused.goneGoal' };

async function download(): Promise<void> {
    const item = shown.value!;
    let workspace = item.goals;
    // Images can only come along while this person may read the open workspace.
    if (['no-write', 'gone-goal'].includes(item.reason) && item.id === (person?.workspace ?? '')) try { workspace = await inlineImages(item.goals); } catch { /* The goals without them. */ }
    saveJson('goaal-unsaved-goals.json', { version: 2, exportedAt: new Date().toISOString(), workspace });
    isTaken.value = true;
}

async function copy(): Promise<void> {
    if (await copyText(shown.value!.goals.tabs.map(describeGoal).join('\n\n'), t('refused.copied'))) isTaken.value = true;
}

function done(): void {
    dropRefused(shown.value!);
    if (access.gone) leaveGone();
}
function drop(): void {
    if (isTaken.value || !shown.value!.goals.tabs.length) done();
    else requestConfirm(t('refused.dropTitle'), t('refused.dropBody'), done, t('refused.drop'));
}
</script>

<template>
  <Dialog
    id="refused-dialog"
    aria-labelledby="refused-dialog-title"
    :visible="visible"
    modal
    :closable="false"
    :close-on-escape="false"
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
  >
    <template #header>
      <h2 id="refused-dialog-title" class="text-sm font-semibold text-ink">{{ t('refused.title') }}</h2>
    </template>
    <div v-if="shown" class="space-y-3 text-xs leading-relaxed text-muted">
      <template v-if="shown.goals.tabs.length">
        <p class="break-words">{{ t(WHY[shown.reason], { name: shown.name || t('places.unknown') }) }}</p>
        <ul class="max-h-[30dvh] list-disc space-y-0.5 overflow-y-auto ps-5 font-medium text-ink">
          <li v-for="goal in shown.goals.tabs" :key="goal.id" class="break-words">{{ goal.tree.title }}</li>
        </ul>
        <div class="flex flex-wrap gap-2">
          <Button id="refused-download" type="button" size="small" :label="t('refused.download')" @click="download()" />
          <Button id="refused-copy" type="button" size="small" severity="secondary" :label="t('refused.copy')" @click="copy()" />
        </div>
      </template>
      <p v-else>{{ t('refused.noGoals') }}</p>
    </div>
    <template #footer>
      <Button id="refused-drop" type="button" size="small" text :severity="isTaken || !shown?.goals.tabs.length ? 'secondary' : 'danger'" :label="t(isTaken || !shown?.goals.tabs.length ? 'places.close' : 'refused.drop')" @click="drop()" />
    </template>
  </Dialog>
</template>
