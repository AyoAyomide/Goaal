<!--
  Join dialog (state.ui.dialog === 'join'): paste a share code (or an old share link) and join the shared goal.
  joinShare() closes the dialog on success and throws a ready-to-show message on failure.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Message from 'primevue/message';
import MemberProfileFields from './MemberProfileFields.vue';
import { joinShare, profileDraft, SHARE_TEXT } from '../../app/sharing.ts';
import { closeDialog, state } from '../../app/store.ts';

const visible = computed(() => state.ui.dialog === 'join');
const code = ref('');
const draft = ref(profileDraft());
const error = ref('');
const busy = ref(false);

watch(visible, open => {
  if (!open) return;
  code.value = '';
  draft.value = profileDraft();
  error.value = '';
  busy.value = false;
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
        {{ SHARE_TEXT.codeLabel }}
        <InputText v-model="code" class="share-input" :placeholder="SHARE_TEXT.joinPlaceholder" autocomplete="off" spellcheck="false" autofocus />
      </label>
      <MemberProfileFields v-model="draft" :disabled="busy" />
      <Message v-if="error" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ error }}</Message>
      <div class="share-row justify-end">
        <Button type="submit" :label="SHARE_TEXT.join" size="small" :loading="busy" :disabled="busy" />
      </div>
    </form>
  </Dialog>
</template>
