<!--
  Share dialog (state.ui.dialog === 'share'): share the active goal through a relay, see how many
  people joined / are working now, copy the invite link, stop sharing (two clicks), or leave a
  goal shared with you. Actions come from src/app/sharing.ts and throw ready-to-show messages.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Message from 'primevue/message';
import { activeShare, ago, copyInviteLink, createShare, leaveShare, relayHost, SHARE_TEXT, sharing, stopShare } from '../../app/sharing.ts';
import { activeTab, closeDialog, state } from '../../app/store.ts';

const visible = computed(() => state.ui.dialog === 'share');
const share = activeShare;
const role = computed(() => share.value?.role ?? 'none');

const relay = ref('');
const relayEdited = ref(false);
const error = ref('');
const busy = ref(false);
const armed = ref(false);
const linkInput = ref<{ $el: HTMLInputElement } | null>(null);

const title = computed(() => share.value ? SHARE_TEXT.titleShared(activeTab.value.tree.title) : SHARE_TEXT.titleNone);

// A relay is already set: keep the address out of the way unless someone wants another.
const savedRelayHost = computed(() => {
  const saved = sharing.status?.relay;
  if (!saved) return null;
  try { return relayHost(saved); } catch { return saved; }
});

// Re-read on every clock tick so "just now" / "N min ago" stays current.
const lastSynced = computed(() => {
  void state.ui.now;
  return SHARE_TEXT.lastSynced(share.value?.lastSyncAt);
});

const syncProblem = computed(() => share.value?.error ? SHARE_TEXT.syncProblem(share.value.error) : '');
const errorText = computed(() => error.value || syncProblem.value);

function reset(): void {
  relay.value = sharing.status?.relay || '';
  relayEdited.value = false;
  error.value = '';
  busy.value = false;
  armed.value = false;
}

watch(visible, open => { if (open) reset(); });
// Switching between "not shared", host and member views starts that view fresh.
watch([role, () => activeTab.value.id], () => { armed.value = false; error.value = ''; });
// Fill in the saved relay once the status arrives, unless the user already typed one.
watch(() => sharing.status?.relay, saved => { if (!relayEdited.value) relay.value = saved || ''; });

async function act(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  error.value = '';
  try { await action(); }
  catch (failure) { error.value = (failure as Error).message; }
  finally { busy.value = false; }
}

function onRelayInput(value: string | undefined): void {
  relay.value = value ?? '';
  relayEdited.value = true;
}

function create(): void {
  const tabId = activeTab.value.id;
  void act(() => createShare(tabId, relay.value));
}

async function copy(): Promise<void> {
  const link = share.value?.link;
  if (!link) return;
  if (!(await copyInviteLink(link))) linkInput.value?.$el.select();
}

function stop(): void {
  if (!armed.value) { armed.value = true; return; }
  const tabId = activeTab.value.id;
  void act(async () => { await stopShare(tabId); armed.value = false; });
}

function leave(): void {
  const tabId = activeTab.value.id;
  void act(() => leaveShare(tabId));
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
    aria-labelledby="share-dialog-title"
    @update:visible="onVisible"
  >
    <template #header>
      <h2 id="share-dialog-title" class="text-[15px] font-semibold">{{ title }}</h2>
    </template>
    <div class="share-body">
      <p v-if="!sharing.available">{{ SHARE_TEXT.unavailable }}</p>

      <template v-else-if="!share">
        <p>{{ SHARE_TEXT.intro }}</p>
        <details v-if="savedRelayHost" class="share-relay">
          <summary>{{ SHARE_TEXT.relayChange(savedRelayHost) }}</summary>
          <label class="share-label">
            {{ SHARE_TEXT.relayLabel }}
            <InputText :model-value="relay" type="url" class="share-input" :placeholder="SHARE_TEXT.relayPlaceholder" @update:model-value="onRelayInput" @keydown.enter.prevent="create" />
          </label>
        </details>
        <label v-else class="share-label">
          {{ SHARE_TEXT.relayLabel }}
          <InputText :model-value="relay" type="url" class="share-input" :placeholder="SHARE_TEXT.relayPlaceholder" @update:model-value="onRelayInput" @keydown.enter.prevent="create" />
        </label>
        <Message v-if="error" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ error }}</Message>
        <div class="share-row">
          <Button :label="SHARE_TEXT.create" size="small" :loading="busy" :disabled="busy" @click="create" />
        </div>
      </template>

      <template v-else-if="share.role === 'host'">
        <div class="share-count" aria-live="polite">
          <div>
            <strong data-joined>{{ share.members?.joined ?? '–' }}</strong>
            <span>{{ SHARE_TEXT.joinedLabel }}</span>
          </div>
          <div>
            <strong data-online>{{ share.members?.online ?? '–' }}</strong>
            <span>{{ SHARE_TEXT.onlineLabel }}</span>
          </div>
        </div>
        <label class="share-label">
          {{ SHARE_TEXT.inviteLabel }}
          <InputText ref="linkInput" :model-value="share.link" readonly class="share-input" @focus="(event: FocusEvent) => (event.target as HTMLInputElement).select()" />
        </label>
        <p>{{ SHARE_TEXT.inviteWarning }}</p>
        <Message v-if="errorText" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ errorText }}</Message>
        <div class="share-row">
          <Button :label="SHARE_TEXT.copy" size="small" @click="copy" />
          <Button :label="armed ? SHARE_TEXT.stopArmed : SHARE_TEXT.stop" size="small" severity="danger" variant="outlined" :loading="busy" :disabled="busy" @click="stop" />
        </div>
        <p>{{ lastSynced }}</p>
      </template>

      <template v-else>
        <p>{{ SHARE_TEXT.memberIntro }}</p>
        <Message v-if="errorText" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ errorText }}</Message>
        <div class="share-row">
          <Button :label="SHARE_TEXT.leave" size="small" severity="danger" variant="outlined" :loading="busy" :disabled="busy" @click="leave" />
        </div>
        <p>{{ lastSynced }}</p>
      </template>
    </div>
  </Dialog>
</template>
