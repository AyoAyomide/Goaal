<!--
  Join dialog (state.ui.dialog === 'join'): paste an invite link or share code (old share links work too) and join the shared goal.
  joinShare() closes the dialog on success and throws a ready-to-show message on failure.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import ProblemLine from '../shell/ProblemLine.vue';
import MemberProfileFields from './MemberProfileFields.vue';
import { joinShare, profileDraft, SHARE_TEXT, sharing } from '../../app/sharing.ts';
import { closeDialog, state } from '../../app/store.ts';

const visible = computed(() => state.ui.dialog === 'join');
const code = ref('');
const draft = ref(profileDraft());
const error = ref('');
const busy = ref(false);

watch(visible, open => {
  if (!open) return;
  code.value = sharing.invite;
  sharing.invite = '';
  draft.value = profileDraft();
  error.value = '';
  busy.value = false;
}, { immediate: true });
// An invite link opens this dialog before the saved name is known.
watch(() => sharing.status?.defaultName, name => {
  if (name && visible.value && !busy.value && !draft.value.name) draft.value.name = name;
});
// Another invite link was opened while this dialog is open.
watch(() => sharing.invite, invite => {
  if (!invite || !visible.value) return;
  code.value = invite;
  sharing.invite = '';
});

async function join(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try { await joinShare(code.value, draft.value); }
  catch (failure) { error.value = (failure as Error).message; }
  finally { busy.value = false; }
}

function onVisible(value: boolean): void {
  if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="share-dialog"
    :style="{ width: 'min(480px, 94vw)' }"
    aria-labelledby="join-dialog-title"
    @update:visible="onVisible"
  >
    <template #header>
      <h2 id="join-dialog-title" class="text-[15px] font-semibold">{{ SHARE_TEXT.joinTitle }}</h2>
    </template>
    <form class="share-body" @submit.prevent="join">
      <p>{{ SHARE_TEXT.joinIntro }}</p>
      <label class="share-label">
        {{ SHARE_TEXT.joinLabel }}
        <InputText v-model="code" class="share-input" :placeholder="SHARE_TEXT.joinPlaceholder" autocomplete="off" spellcheck="false" autofocus />
      </label>
      <MemberProfileFields v-model="draft" :disabled="busy" />
      <ProblemLine v-if="error" :text="error" />
      <div class="share-row justify-end">
        <Button type="submit" :label="SHARE_TEXT.join" size="small" :loading="busy" :disabled="busy" />
      </div>
    </form>
  </Dialog>
</template>
