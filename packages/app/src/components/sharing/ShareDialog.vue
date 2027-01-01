<!--
  Members dialog (state.ui.dialog === 'share'): who has the active goal, and below them the invite link.
  Four tabs: People, and the agents in Chat, Code and Bots (see known-agents.ts). Agents are those who joined, those
  on the goal's tasks and chats, and the ones that are connected. You come first in yours. Hosts can remove a member,
  copy or create the invite link, and stop sharing (two clicks). Everyone can edit their own profile
  for this goal, and members can leave.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { Copy, Users } from '@lucide/vue';
import ProblemLine from '../shell/ProblemLine.vue';
import MemberIdentity from './MemberIdentity.vue';
import MemberProfileFields from './MemberProfileFields.vue';
import { inCloud, siteRelay } from '../../local-api.ts';
import { activeShare, copyInvite, createShare, lastSync, leaveShare, listShareMembers, memberLabel, profileDraft, removeShareMember, saveProfile, setShareChats, SHARE_TEXT, sharing, shortMemberId, stopShare } from '../../app/sharing.ts';
import type { ShareMember } from '../../app/sharing.ts';
import { isConnectionProblem, TOO_SLOW } from '../../app/connection-problem.ts';
import { inviteLink } from '../../app/invite.ts';
import { agentsFor, groupOf, loadAgents, loadConnected } from '../../app/people.ts';
import { AGENT_GROUPS } from '../../../../server/src/shared/known-agents.ts';
import type { AgentGroup } from '../../../../server/src/shared/known-agents.ts';
import { activeTab, closeDialog, state } from '../../app/store.ts';

const visible = computed(() => state.ui.dialog === 'share');
const share = activeShare;
const role = computed(() => share.value?.role ?? 'none');

const relay = ref('');
const relayEdited = ref(false);
const relayFailed = ref(false);
const error = ref('');
const busy = ref(false);
const armed = ref(false);
const editing = ref(false);
const draft = ref(profileDraft());
const ownIdentity = computed(() => ({
  memberId: share.value?.memberId,
  name: sharing.status?.defaultName,
  kind: 'person' as const,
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
const linkInput = ref<{ $el: HTMLInputElement } | null>(null);

// Only the host decides these. Older servers cannot share chats.
const hasPermissions = computed(() => sharing.available && role.value !== 'member'
  && (share.value ? share.value.chats !== undefined : Boolean(sharing.status?.canShareChats)));
const link = computed(() => share.value ? inviteLink(share.value.code) : '');

// Online, the server decides.
const savedRelay = computed(() => (!inCloud && siteRelay) || sharing.status?.relay || '');
// Asks for an address only when no relay is set, or when the one this computer used last didn't work.
const asksRelay = computed(() => !inCloud && (!savedRelay.value || (!siteRelay && relayFailed.value)));

// Re-read on every clock tick so "just now" / "N min ago" stays current.
const lastSynced = computed(() => {
  void state.ui.now;
  return SHARE_TEXT.lastSynced(share.value && lastSync(share.value));
});

// What the last sync ran into. Shown once.
const syncError = computed(() => share.value?.error || (share.value && sharing.stale ? TOO_SLOW : ''));

function reset(): void {
  relay.value = savedRelay.value;
  relayEdited.value = false;
  relayFailed.value = false;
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
watch(savedRelay, saved => { if (!relayEdited.value) relay.value = saved; });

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
  void act(async () => {
    try { await createShare(tabId, relay.value, chatsWanted.value); }
    catch (failure) { relayFailed.value = true; throw failure; }
  });
}

async function copy(): Promise<void> {
  if (link.value && !(await copyInvite(link.value, 'Invite link copied'))) linkInput.value?.$el.select();
}

function copyCode(): void {
  if (share.value) void copyInvite(share.value.code, 'Share code copied');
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
// The request that is still open, or 0.
let openId = 0;

// Quiet refresh keeps the current list in place while checking for changes.
async function loadPeople(quiet = false): Promise<void> {
  const tabId = share.value?.tabId;
  if (!tabId) return;
  const id = ++loadId;
  openId = id;
  if (!quiet) people.value = { ...people.value, loading: true, error: '' };
  try {
    const result = await listShareMembers(tabId);
    if (id !== loadId) return;
    people.value = { loading: false, error: '', list: result.members, loaded: true };
    if (confirming.value && !result.members?.some(member => member.memberId === confirming.value)) confirming.value = null;
  } catch (failure) {
    if (id !== loadId) return;
    people.value = { ...people.value, loading: false, error: (failure as Error).message };
  } finally {
    if (openId === id) openId = 0;
  }
}

watch([isHost, () => share.value?.tabId], ([host]) => {
  confirming.value = null;
  removeError.value = '';
  people.value = { loading: false, error: '', list: null, loaded: false };
  if (host) void loadPeople();
}, { immediate: true });
// A member can change their name or provider without changing the counts. On a slow relay an answer
// takes longer than the time between two checks, so wait for the open request.
watch(() => sharing.status, () => {
  if (isHost.value && !openId && !removing.value) void loadPeople(true);
});

// Only the host can ask who joined, and some relays only count people.
const membersUnknown = computed(() => role.value === 'member'
  || (role.value === 'host' && !people.value.list && (people.value.loaded || Boolean(people.value.error))));
const agents = computed(() => agentsFor(activeTab.value.id, membersUnknown.value ? null : people.value.list ?? []));
const agentPlace = (memberId?: string): string => {
  if (!memberId) return SHARE_TEXT.agentHere;
  const owner = people.value.list?.find(member => member.memberId === memberId);
  return owner ? SHARE_TEXT.agentWith(memberLabel(owner)) : SHARE_TEXT.agentElsewhere;
};
type Kind = 'people' | AgentGroup;
const KINDS: readonly Kind[] = ['people', ...AGENT_GROUPS];
const kindOf = ({ kind, providerHandle, name }: { kind?: string; providerHandle?: string; name?: string | null }): Kind =>
  kind === 'agent' ? groupOf({ provider: providerHandle, name: name ?? '' }) : 'people';
const ownKind = computed(() => kindOf(ownIdentity.value));
const shownKind = ref<Kind>('people');
// Start where you are listed, also after you change your profile.
watch([visible, ownKind, () => activeTab.value.id], () => { shownKind.value = ownKind.value; }, { immediate: true });
const joined = computed(() => (people.value.list ?? []).filter(member => kindOf(member) === shownKind.value));
const shownAgents = computed(() => agents.value.filter(agent => groupOf(agent) === shownKind.value));
const kinds = computed(() => KINDS.map(kind => ({
  kind,
  label: SHARE_TEXT[`${kind}Tab`],
  count: (people.value.list ?? []).filter(member => kindOf(member) === kind).length
    + (ownKind.value === kind ? 1 : 0) + (kind === 'people' ? 0 : agents.value.filter(agent => groupOf(agent) === kind).length),
})));
const isEmpty = computed(() => shownKind.value !== 'people' && !kinds.value.find(({ kind }) => kind === shownKind.value)!.count);

// Arrow keys move between the tabs, and around at the ends.
function moveKind(by: 1 | -1): void {
  shownKind.value = KINDS[(KINDS.indexOf(shownKind.value) + by + KINDS.length) % KINDS.length]!;
  void nextTick(() => document.getElementById(`share-tab-${shownKind.value}`)?.focus());
}

watch([visible, () => activeTab.value.id], ([open, goalId]) => { if (open) void loadAgents(goalId); }, { immediate: true });
// An app that connects while the dialog is open shows up by itself.
watch(() => sharing.status, () => { if (visible.value) void loadConnected(); });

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
      <div class="flex flex-1 min-w-0 items-center justify-between gap-3">
        <h2 id="share-dialog-title" class="flex items-center gap-2 text-[15px] font-semibold"><Users class="w-4 h-4" aria-hidden="true" />{{ SHARE_TEXT.title }}</h2>
        <span v-if="share" class="mr-2 text-right text-xs text-muted" :title="lastSynced" data-last-synced>
          <ProblemLine v-if="isConnectionProblem(syncError)" :text="syncError" :offline="SHARE_TEXT.notConnected" data-sync-problem />
          <template v-else>{{ lastSynced }}</template>
        </span>
      </div>
    </template>
    <form v-if="editing && share" class="share-body" @submit.prevent="save">
      <MemberProfileFields v-model="draft" :disabled="busy" :host="role === 'host'" />
      <ProblemLine v-if="error" :text="error" />
      <div class="share-row justify-end">
        <Button type="button" label="Cancel" size="small" severity="secondary" variant="outlined" :disabled="busy" @click="editing = false; error = ''" />
        <Button type="submit" label="Save profile" size="small" :loading="busy" :disabled="busy" />
      </div>
    </form>
    <div v-else class="share-body">
      <div class="share-tabs" role="tablist" aria-labelledby="share-dialog-title" @keydown.left.prevent="moveKind(-1)" @keydown.right.prevent="moveKind(1)">
        <button
          v-for="tab in kinds"
          :id="`share-tab-${tab.kind}`"
          :key="tab.kind"
          type="button"
          role="tab"
          class="share-tab"
          aria-controls="share-people"
          :aria-selected="shownKind === tab.kind"
          :tabindex="shownKind === tab.kind ? 0 : -1"
          @click="shownKind = tab.kind"
        >{{ tab.label }} <span class="share-tab-count">{{ tab.count }}</span></button>
      </div>
      <section id="share-people" class="share-people" role="tabpanel" :aria-labelledby="`share-tab-${shownKind}`" data-share-people>
        <ul v-if="!isEmpty" class="share-people-list">
          <li v-if="ownKind === shownKind" class="share-person" data-you>
            <div class="share-person-row">
              <MemberIdentity :member="ownIdentity" you>{{ role === 'host' ? SHARE_TEXT.host : role === 'none' ? SHARE_TEXT.onlyYou : SHARE_TEXT.joined }}</MemberIdentity>
              <Button v-if="role === 'host' || share?.memberId" label="Edit profile" size="small" severity="secondary" variant="outlined" :disabled="busy" @click="editProfile" />
            </div>
          </li>
          <template v-if="role === 'host'">
            <li v-for="member in joined" :key="member.memberId" class="share-person" :data-member="member.memberId">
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
                <ProblemLine v-if="removeError" :text="removeError" />
                <div class="share-row">
                  <Button :label="SHARE_TEXT.removeYes" size="small" severity="danger" :loading="removing" :disabled="removing" data-confirm-remove @click="confirmRemove(member)" />
                  <Button :label="SHARE_TEXT.removeCancel" size="small" severity="secondary" variant="outlined" :disabled="removing" @click="cancelRemove(member.memberId)" />
                </div>
              </div>
            </li>
          </template>
          <template v-if="shownKind !== 'people'">
            <li v-for="agent in shownAgents" :key="`${agent.memberId}/${agent.provider}:${agent.name}`" class="share-person" data-goal-agent>
              <div class="share-person-row">
                <MemberIdentity :member="{ kind: 'agent', name: agent.name, providerHandle: agent.provider }">{{ agentPlace(agent.memberId) }}</MemberIdentity>
              </div>
            </li>
          </template>
        </ul>
        <p v-else-if="role !== 'host' || people.loaded || people.error" data-agents-empty>{{ shownKind === 'people' ? '' : SHARE_TEXT.empty[shownKind] }}</p>
        <template v-if="role === 'host'">
          <p v-if="people.loading && !people.loaded" role="status" data-people-loading>{{ SHARE_TEXT.peopleLoading }}</p>
          <!-- With a list on screen, the note at the top of the dialog is enough. -->
          <template v-else-if="people.error && !(people.loaded && isConnectionProblem(people.error))">
            <ProblemLine :text="people.error" :offline="SHARE_TEXT.offline" data-people-error />
            <div class="share-row">
              <Button :label="SHARE_TEXT.peopleRetry" size="small" severity="secondary" variant="outlined" @click="loadPeople()" />
            </div>
          </template>
          <template v-else-if="people.loaded">
            <p v-if="people.list === null" data-people-count-only>{{ SHARE_TEXT.peopleCountOnly }} {{ share?.members ? `Joined: ${share.members.joined}.` : '' }}</p>
            <p v-else-if="shownKind === 'people' && !joined.length" data-people-empty>{{ SHARE_TEXT.peopleEmpty }}</p>
          </template>
        </template>
        <template v-else-if="share">
          <p v-if="!share.memberId">Update Goaal on this computer to edit your profile.</p>
          <p>{{ SHARE_TEXT.hostSeesAll }}</p>
        </template>
      </section>

      <section v-if="hasPermissions" class="share-section" aria-labelledby="share-permissions-title" data-share-permissions>
        <h3 id="share-permissions-title" class="share-people-title">{{ SHARE_TEXT.permissionsTitle }}</h3>
        <label v-if="!share" class="share-chats" :title="SHARE_TEXT.chatsNew">
          <input v-model="chatsWanted" type="checkbox" :disabled="busy" />
          <strong>{{ SHARE_TEXT.chats }}</strong>
        </label>
        <template v-else>
          <label class="share-chats" :title="share.chats ? SHARE_TEXT.chatsOn : SHARE_TEXT.chatsOff">
            <input type="checkbox" :checked="share.chats" @change="toggleChats" />
            <strong>{{ SHARE_TEXT.chats }}</strong>
          </label>
          <p v-if="share.chatsTrimmed">{{ SHARE_TEXT.chatsTrimmed }}</p>
          <p v-if="share.chats && !share.profile && !sharing.status?.defaultName" data-host-no-name>{{ SHARE_TEXT.chatsNoName }}</p>
        </template>
      </section>

      <template v-if="sharing.available && role === 'member' && share">
        <p>{{ SHARE_TEXT.memberIntro }}</p>
        <p v-if="share.chats !== undefined" data-member-chats>{{ share.chats ? SHARE_TEXT.chatsMemberOn : SHARE_TEXT.chatsMemberOff }}<template v-if="share.chatsTrimmed"> {{ SHARE_TEXT.chatsTrimmed }}</template></p>
        <ProblemLine v-if="error" :text="error" />
        <div class="share-row">
          <Button :label="SHARE_TEXT.leave" size="small" severity="danger" variant="outlined" :loading="busy" :disabled="busy" @click="leave" />
        </div>
      </template>

      <!-- A lost connection shows at the top. -->
      <ProblemLine v-if="syncError && !isConnectionProblem(syncError)" :text="syncError" />

      <p v-if="!sharing.available">{{ SHARE_TEXT.unavailable }}</p>
      <section v-else-if="role !== 'member'" class="share-section" aria-labelledby="share-invite-title" data-share-invite>
        <h3 id="share-invite-title" class="share-people-title">{{ SHARE_TEXT.inviteTitle }}</h3>
        <template v-if="!share">
          <p v-if="savedRelay || !inCloud">{{ SHARE_TEXT.intro }}</p>
          <p v-if="!savedRelay" data-relay-needed>{{ SHARE_TEXT.relayNeeded }} <a v-if="!inCloud" :href="SHARE_TEXT.relayHelpUrl" target="_blank" rel="noopener" class="font-medium text-emerald-600 dark:text-emerald-400 underline">{{ SHARE_TEXT.relayHelp }}</a></p>
          <label v-if="asksRelay" class="share-label">
            {{ SHARE_TEXT.relayLabel }}
            <InputText :model-value="relay" type="url" class="share-input" :placeholder="SHARE_TEXT.relayPlaceholder" @update:model-value="onRelayInput" @keydown.enter.prevent="create" />
          </label>
          <ProblemLine v-if="error" :text="error" />
          <div v-if="savedRelay || asksRelay" class="share-row">
            <Button :label="SHARE_TEXT.create" size="small" :loading="busy" :disabled="busy" @click="create" />
          </div>
        </template>
        <template v-else>
          <div class="share-link">
            <InputText ref="linkInput" :model-value="link" readonly class="share-input" spellcheck="false" :aria-label="SHARE_TEXT.linkLabel" @focus="(event: FocusEvent) => (event.target as HTMLInputElement).select()" />
            <button type="button" class="share-link-copy" :aria-label="SHARE_TEXT.copyCode" :title="SHARE_TEXT.copyCode" @click="copyCode"><Copy class="w-4 h-4" aria-hidden="true" /></button>
          </div>
          <p>{{ SHARE_TEXT.inviteWarning }}</p>
          <ProblemLine v-if="error" :text="error" />
          <div class="share-row">
            <Button :label="SHARE_TEXT.copy" size="small" @click="copy" />
            <Button :label="armed ? SHARE_TEXT.stopArmed : SHARE_TEXT.stop" size="small" severity="danger" variant="outlined" :loading="busy" :disabled="busy" @click="stop" />
          </div>
        </template>
      </section>
    </div>
  </Dialog>
</template>

<style>
.share-chats { display: flex; gap: 10px; align-items: center; font-size: 13px; cursor: pointer; }
.share-chats input { width: 16px; height: 16px; flex: none; accent-color: var(--accent-primary, #059669); }
.share-chats strong { font-weight: 600; }
.share-link { position: relative; }
.share-link .share-input { padding-right: 40px; text-overflow: ellipsis; }
.share-link-copy { position: absolute; top: 0; right: 0; bottom: 0; width: 36px; display: flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--ink-muted, #575B53); cursor: pointer; }
.share-link-copy:hover { color: var(--accent-primary, #059669); }
.share-link-copy:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: -2px; }
.dark .share-link-copy { color: var(--ink-muted, #9499AB); }
.dark .share-link-copy:hover { color: #34D399; }
.share-people { display: grid; gap: 6px; }
.share-tabs { display: flex; gap: 4px; padding: 3px; border-radius: 10px; background: var(--surface-subtle, #F1F2EC); }
.share-tab { flex: 1 1 auto; padding: 6px 4px; white-space: nowrap; border-radius: 8px; font-size: 12px; font-weight: 600; color: var(--ink-muted, #575B53); cursor: pointer; }
.share-tab[aria-selected="true"] { color: var(--ink-primary, #11131A); background: var(--surface-card, #FFFFFF); box-shadow: 0 1px 2px rgba(17, 19, 26, 0.12); }
.share-tab:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: 1px; }
.share-tab-count { margin-left: 2px; font-weight: 500; color: var(--ink-muted, #575B53); }
.dark .share-tabs { background: var(--surface-subtle, #1B1E28); }
.dark .share-tab, .dark .share-tab-count { color: var(--ink-muted, #9499AB); }
.dark .share-tab[aria-selected="true"] { color: var(--ink-primary, #F5F6FA); background: var(--surface-elevated, #222634); }
.share-section { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border-subtle, #E2E3DC); }
.dark .share-section { border-color: var(--border-subtle, rgba(255, 255, 255, 0.10)); }
.share-people-title { font-size: 12px; font-weight: 600; }
.share-people-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.share-person { display: grid; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-subtle, #E2E3DC); border-radius: 10px; }
.share-person-row { display: flex; gap: 10px; align-items: center; }
.share-person-confirm { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid var(--border-subtle, #E2E3DC); }
.dark .share-person, .dark .share-person-confirm { border-color: var(--border-subtle, rgba(255, 255, 255, 0.10)); }
</style>
