<!--
  Share dialog (state.ui.dialog === 'share'): share the active goal through a relay, see how many
  people joined / are working now, copy the share code, stop sharing (two clicks), or leave a
  goal shared with you. The host also sees each person who joined, by the name they set (or
  "Member abcdefgh"), with the short member ID beside it, and can remove one (the dialog asks
  first); their copy then stops syncing. Actions come from src/app/sharing.ts and throw ready-to-show messages.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Message from 'primevue/message';
import { activeShare, ago, copyShareCode, createShare, leaveShare, listShareMembers, memberLabel, relayHost, removeShareMember, SHARE_TEXT, sharing, shortMemberId, stopShare } from '../../app/sharing.ts';
import type { ShareMember } from '../../app/sharing.ts';
import { activeTab, closeDialog, state } from '../../app/store.ts';

const visible = computed(() => state.ui.dialog === 'share');
const share = activeShare;
const role = computed(() => share.value?.role ?? 'none');

const relay = ref('');
const relayEdited = ref(false);
const error = ref('');
const busy = ref(false);
const armed = ref(false);
const codeInput = ref<{ $el: HTMLInputElement } | null>(null);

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

watch(visible, open => { if (open) reset(); }, { immediate: true });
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
  const code = share.value?.code;
  if (!code) return;
  if (!(await copyShareCode(code))) codeInput.value?.$el.select();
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

// People who joined (host only). list is null when the relay only counts people.
const people = ref<{ loading: boolean; error: string; list: ShareMember[] | null; loaded: boolean }>({ loading: false, error: '', list: null, loaded: false });
const confirming = ref<string | null>(null);
const removing = ref(false);
const removeError = ref('');
const isHost = computed(() => visible.value && sharing.available && share.value?.role === 'host');
let loadId = 0;

// quiet: refresh without the loading line (used when the joined count changes).
async function loadPeople(quiet = false): Promise<void> {
  const tabId = share.value?.tabId;
  if (!tabId) return;
  const id = ++loadId;
  if (!quiet || !people.value.loaded) people.value = { ...people.value, loading: true, error: '' };
  try {
    const result = await listShareMembers(tabId);
    if (id !== loadId) return;
    people.value = { loading: false, error: '', list: result.members, loaded: true };
    if (confirming.value && !result.members?.some(member => member.memberId === confirming.value)) confirming.value = null;
  } catch (failure) {
    if (id !== loadId) return;
    people.value = { ...people.value, loading: false, error: (failure as Error).message };
  }
}

watch([isHost, () => share.value?.tabId], ([host]) => {
  confirming.value = null;
  removeError.value = '';
  people.value = { loading: false, error: '', list: null, loaded: false };
  if (host) void loadPeople();
}, { immediate: true });
// The 5 s poll updates the counts; when they change, read the list again.
watch(() => [share.value?.members?.joined, share.value?.members?.online], (now, before) => {
  if (isHost.value && people.value.loaded && String(now) !== String(before)) void loadPeople(true);
});

const memberName = (member: ShareMember): string => memberLabel(member);
// Named members also show their short ID, so two people with the same name can be told apart.
const hasName = (member: ShareMember): boolean => memberName(member) !== SHARE_TEXT.memberName(member.memberId);
const memberJoined = (member: ShareMember): string => { void state.ui.now; return SHARE_TEXT.memberJoined(member.joinedAt); };

async function askRemove(member: ShareMember): Promise<void> {
  confirming.value = member.memberId;
  removeError.value = '';
  await nextTick();
  document.querySelector<HTMLButtonElement>('[data-confirm-remove]')?.focus();
}

function cancelRemove(memberId: string): void {
  confirming.value = null;
  void nextTick(() => document.querySelector<HTMLButtonElement>(`[data-remove-member="${memberId}"]`)?.focus());
}

async function confirmRemove(member: ShareMember): Promise<void> {
  const tabId = share.value?.tabId;
  if (!tabId) return;
  removing.value = true;
  removeError.value = '';
  try {
    await removeShareMember(tabId, member);
    confirming.value = null;
    await loadPeople(true);
  } catch (failure) {
    removeError.value = (failure as Error).message;
  } finally {
    removing.value = false;
  }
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
        <section class="share-people" aria-labelledby="share-people-title" data-share-people>
          <h3 id="share-people-title" class="share-people-title">{{ SHARE_TEXT.peopleTitle }}</h3>
          <p v-if="people.loading" role="status" data-people-loading>{{ SHARE_TEXT.peopleLoading }}</p>
          <template v-else-if="people.error">
            <Message severity="error" size="small" variant="simple" class="share-error" role="alert" data-people-error>{{ people.error }}</Message>
            <div class="share-row">
              <Button :label="SHARE_TEXT.peopleRetry" size="small" severity="secondary" variant="outlined" @click="loadPeople()" />
            </div>
          </template>
          <template v-else-if="people.loaded">
            <p v-if="people.list === null" data-people-count-only>{{ SHARE_TEXT.peopleCountOnly }}</p>
            <p v-else-if="!people.list.length" data-people-empty>{{ SHARE_TEXT.peopleEmpty }}</p>
            <ul v-else class="share-people-list" aria-labelledby="share-people-title">
              <li v-for="member in people.list" :key="member.memberId" class="share-person" :data-member="member.memberId">
                <div class="share-person-row">
                  <span class="share-person-dot" :class="{ online: member.online }" aria-hidden="true" />
                  <span class="share-person-text">
                    <span class="share-person-name" :class="{ named: hasName(member) }" :title="SHARE_TEXT.memberIdTitle(member.memberId)" data-member-name>{{ memberName(member) }}<span v-if="hasName(member)" class="share-person-id" data-member-id> · {{ shortMemberId(member.memberId) }}</span></span>
                    <span class="share-person-meta">{{ member.online ? SHARE_TEXT.memberOnline : SHARE_TEXT.memberOffline }} · {{ memberJoined(member) }}</span>
                  </span>
                  <Button
                    v-if="confirming !== member.memberId"
                    :label="SHARE_TEXT.remove"
                    :aria-label="SHARE_TEXT.removeLabel(hasName(member) ? `${memberName(member)} (${shortMemberId(member.memberId)})` : memberName(member))"
                    :data-remove-member="member.memberId"
                    size="small"
                    severity="danger"
                    variant="text"
                    :disabled="removing"
                    @click="askRemove(member)"
                  />
                </div>
                <div v-if="confirming === member.memberId" class="share-person-confirm" role="group" :aria-label="SHARE_TEXT.removeLabel(memberName(member))">
                  <p>{{ SHARE_TEXT.removeConfirm(memberName(member)) }}</p>
                  <Message v-if="removeError" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ removeError }}</Message>
                  <div class="share-row">
                    <Button :label="SHARE_TEXT.removeYes" size="small" severity="danger" :loading="removing" :disabled="removing" data-confirm-remove @click="confirmRemove(member)" />
                    <Button :label="SHARE_TEXT.removeCancel" size="small" severity="secondary" variant="outlined" :disabled="removing" @click="cancelRemove(member.memberId)" />
                  </div>
                </div>
              </li>
            </ul>
          </template>
        </section>
        <label class="share-label">
          {{ SHARE_TEXT.codeLabel }}
          <InputText ref="codeInput" :model-value="share.code" readonly class="share-input" spellcheck="false" @focus="(event: FocusEvent) => (event.target as HTMLInputElement).select()" />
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

<style>
.share-people { display: grid; gap: 6px; }
.share-people-title { font-size: 12px; font-weight: 600; }
.share-people-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.share-person { display: grid; gap: 8px; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 10px; }
.share-person-row { display: flex; gap: 10px; align-items: center; }
.share-person-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #94a3b8; }
.share-person-dot.online { background: #16a34a; }
.share-person-text { display: grid; flex: 1; min-width: 0; }
.share-person-name { font: 600 12px ui-monospace, SFMono-Regular, Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.share-person-name.named { font-family: inherit; font-size: 13px; }
.share-person-id { font: 400 11px ui-monospace, SFMono-Regular, Consolas, monospace; color: #64748b; }
.share-person-meta { font-size: 11px; color: #64748b; }
.share-person-confirm { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid #e2e8f0; }
.dark .share-person, .dark .share-person-confirm { border-color: #404040; }
.dark .share-person-meta, .dark .share-person-id { color: #a3a3a3; }
.dark .share-person-dot { background: #737373; }
.dark .share-person-dot.online { background: #4ade80; }
</style>
