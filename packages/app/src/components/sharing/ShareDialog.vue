<!--
  Share dialog (state.ui.dialog === 'share'): share the active goal through a relay, see how many
  people joined / are working now, copy the share code, stop sharing (two clicks), or leave a
  goal shared with you. Hosts can see member profiles and remove a member. Members can
  edit their own profile for this goal.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Message from 'primevue/message';
import MemberIdentity from './MemberIdentity.vue';
import MemberProfileFields from './MemberProfileFields.vue';
import { activeShare, profileDraft, saveProfile, copyShareCode, createShare, leaveShare, listShareMembers, memberLabel, relayHost, removeShareMember, setShareChats, SHARE_TEXT, sharing, shortMemberId, stopShare } from '../../app/sharing.ts';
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
const editing = ref(false);
const draft = ref(profileDraft());
const ownIdentity = computed(() => ({
  memberId: share.value?.memberId ?? '',
  name: sharing.status?.defaultName,
  ...share.value?.profile,
}));

function editProfile(): void {
  draft.value = profileDraft(share.value?.profile);
  error.value = '';
  editing.value = true;
}

function save(): void {
  if (busy.value) return;
  const tabId = activeTab.value.id;
  void act(async () => {
    await saveProfile(tabId, draft.value);
    editing.value = false;
  });
}
const chatsWanted = ref(true);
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
  editing.value = false;
  chatsWanted.value = true;
}

function toggleChats(event: Event): void {
  const box = event.target as HTMLInputElement;
  const on = box.checked;
  // The box shows what is saved, so it moves only when the change worked.
  box.checked = !on;
  if (!busy.value) void act(() => setShareChats(activeTab.value.id, on));
}

watch(visible, open => { if (open) reset(); }, { immediate: true });
// Switching between "not shared", host and member views starts that view fresh.
watch([role, () => activeTab.value.id], () => { armed.value = false; editing.value = false; error.value = ''; });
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
  void act(() => createShare(tabId, relay.value, chatsWanted.value));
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

// Quiet refresh keeps the current list in place while checking for changes.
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
// A member can change their name or provider without changing the counts.
watch(() => sharing.status, () => {
  if (isHost.value && people.value.loaded && !removing.value) void loadPeople(true);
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
        <label v-if="sharing.status?.canShareChats" class="share-chats">
          <input v-model="chatsWanted" type="checkbox" :disabled="busy" aria-describedby="share-chats-note" />
          <span><strong>{{ SHARE_TEXT.chats }}</strong><span id="share-chats-note">{{ SHARE_TEXT.chatsNew }}</span></span>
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
                  <MemberIdentity :member="member">{{ member.online ? SHARE_TEXT.memberOnline : SHARE_TEXT.memberOffline }} · {{ memberJoined(member) }}</MemberIdentity>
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
                  <p v-if="hasName(member)" class="font-mono text-xs">Member {{ shortMemberId(member.memberId) }}</p>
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
        <label v-if="share.chats !== undefined" class="share-chats">
          <input type="checkbox" :checked="share.chats" aria-describedby="share-chats-note" @change="toggleChats" />
          <span>
            <strong>{{ SHARE_TEXT.chats }}</strong>
            <span id="share-chats-note">{{ share.chats ? SHARE_TEXT.chatsOn : SHARE_TEXT.chatsOff }}<template v-if="share.chatsTrimmed"> {{ SHARE_TEXT.chatsTrimmed }}</template></span>
          </span>
        </label>
        <p v-if="share.chats && !sharing.status?.defaultName" data-host-no-name>{{ SHARE_TEXT.chatsNoName }}</p>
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
        <form v-if="editing" class="grid gap-3" @submit.prevent="save">
          <MemberProfileFields v-model="draft" :disabled="busy" />
          <Message v-if="error" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ error }}</Message>
          <div class="share-row justify-end">
            <Button type="button" label="Cancel" size="small" severity="secondary" variant="outlined" :disabled="busy" @click="editing = false; error = ''" />
            <Button type="submit" label="Save profile" size="small" :loading="busy" :disabled="busy" />
          </div>
        </form>
        <template v-else>
          <p>{{ SHARE_TEXT.memberIntro }}</p>
          <p v-if="share.chats !== undefined" data-member-chats>{{ share.chats ? SHARE_TEXT.chatsMemberOn : SHARE_TEXT.chatsMemberOff }}<template v-if="share.chatsTrimmed"> {{ SHARE_TEXT.chatsTrimmed }}</template></p>
          <div v-if="share.memberId" class="share-person">
            <div class="share-person-row">
              <MemberIdentity :member="ownIdentity" />
              <Button label="Edit profile" size="small" severity="secondary" variant="outlined" :disabled="busy" @click="editProfile" />
            </div>
          </div>
          <p v-else>Update Goaal on this computer to edit your profile.</p>
          <Message v-if="errorText" severity="error" size="small" variant="simple" class="share-error" role="alert">{{ errorText }}</Message>
          <div class="share-row">
            <Button :label="SHARE_TEXT.leave" size="small" severity="danger" variant="outlined" :loading="busy" :disabled="busy" @click="leave" />
          </div>
        </template>
        <p>{{ lastSynced }}</p>
      </template>
    </div>
  </Dialog>
</template>

<style>
.share-chats { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; cursor: pointer; }
.share-chats input { width: 16px; height: 16px; margin-top: 1px; flex: none; accent-color: #4f46e5; }
.share-chats strong { display: block; font-weight: 600; }
#share-chats-note { font-size: 12px; color: #64748b; }
.dark #share-chats-note { color: #a3a3a3; }
.share-people { display: grid; gap: 6px; }
.share-people-title { font-size: 12px; font-weight: 600; }
.share-people-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.share-person { display: grid; gap: 8px; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 10px; }
.share-person-row { display: flex; gap: 10px; align-items: center; }
.share-person-confirm { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid #e2e8f0; }
.dark .share-person, .dark .share-person-confirm { border-color: #404040; }
</style>
