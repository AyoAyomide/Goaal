<!-- The people in the open workspace (src/app/workspace-people.ts): their access, which the owner can change, invites, and
     your own name. Then your own connected computers. Drafts have no people, so there it has only the computers. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Check, Copy, Link2, LoaderCircle, LogOut, PenLine, X } from '@lucide/vue';
import { access } from '../../app/access.ts';
import { account } from '../../app/account.ts';
import { gradientOf } from '../../app/colors.ts';
import { askLeave, openPlace, places } from '../../app/places.ts';
import { closeDialog, copyText, requestConfirm, state } from '../../app/store.ts';
import { changePerson, endInvite, lastName, makeInvite, readTeam, removePerson, team } from '../../app/workspace-people.ts';
import type { WorkspacePerson } from '../../app/workspace-people.ts';
import { accessText, workspaceInviteLink } from '../../app/workspace-invite.ts';
import { avatar } from '../../chat-posts.ts';
import { pollEvery } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';
import AccessMenu from './AccessMenu.vue';
import ConnectedComputers from './ConnectedComputers.vue';

const visible = computed(() => state.ui.dialog === 'people');
const problem = ref('');
const busy = ref('');
const me = computed(() => team.people.find(({ id }) => id === team.me));
const myName = ref('');
const invite = ref({ read: true, write: true });
const made = ref<{ id: string; link: string; expiresAt: string } | null>(null);
// A link goes when its invite is used or ended.
watch(() => team.invites, (now, before) => {
    const isIn = (list: typeof now): boolean => list.some(({ id }) => id === made.value?.id);
    if (isIn(before) && !isIn(now)) made.value = null;
});
const isNaming = ref(false);
// Escape closes an open menu, and not the window under it.
const isMenuOpen = ref(false);
function onMenu(isOpen: boolean): void {
    if (isOpen) isMenuOpen.value = true;
    else setTimeout(() => { isMenuOpen.value = false; });
}

const isMe = (person: WorkspacePerson): boolean => person.id === team.me;
const date = (time: string): string => formatDate(time, { day: 'numeric', month: 'long', year: 'numeric' });

// One request at a time. `what` is the button that waits.
async function run(what: string, work: () => Promise<unknown>): Promise<boolean> {
    if (busy.value) return false;
    busy.value = what;
    problem.value = '';
    try { await work(); return true; } catch (error) {
        problem.value = (error as Error).message;
        // What shows is what the server has.
        await readTeam().catch(() => {});
        return false;
    } finally { busy.value = ''; }
}

let timer: ReturnType<typeof setInterval> | undefined;
watch(visible, open => {
    clearInterval(timer);
    if (!open) return;
    made.value = null;
    isNaming.value = false;
    isMenuOpen.value = false;
    problem.value = '';
    account.problem = null;
    if (places.isDrafts) return;
    invite.value = { read: true, write: true };
    myName.value = me.value?.name || lastName();
    // Not over what someone typed while this was on its way.
    void run('read', readTeam).then(() => { myName.value ||= me.value?.name ?? ''; });
    timer = setInterval(() => { if (!busy.value && !document.hidden) void readTeam().catch(() => {}); }, pollEvery(3000));
}, { immediate: true });
onBeforeUnmount(() => clearInterval(timer));

function askRemove(person: WorkspacePerson): void {
    requestConfirm(t('people.removeTitle', { name: person.name }), t('people.removeBody'), () => void run(person.id, () => removePerson(person.id)), t('people.remove'));
}

async function rename(isOn: boolean): Promise<void> {
    isNaming.value = isOn;
    myName.value = me.value?.name || lastName();
    await nextTick();
    if (isOn) document.querySelector<HTMLInputElement>('#people-name')?.select();
    else document.getElementById('people-rename')?.focus();
}
async function saveName(): Promise<void> {
    const name = myName.value.trim();
    if (!name) return;
    if (name === me.value?.name || await run('name', () => changePerson(team.me, { name }))) void rename(false);
}

// A name that is being changed counts after it is saved.
const inviter = computed(() => (me.value?.name || myName.value).trim());
async function addInvite(): Promise<void> {
    const name = inviter.value;
    if (!name) return;
    made.value = null;
    await run('invite', async () => {
        const { id, code, expiresAt } = await makeInvite({ ...invite.value, name });
        made.value = { id, link: workspaceInviteLink(code), expiresAt };
    });
}

// The question about leaving is on top of this dialog, and then the page closes.
function leave(): void { closeDialog(); askLeave(); }
</script>

<template>
  <Dialog
    id="people-dialog"
    aria-labelledby="people-dialog-title"
    :visible="visible"
    modal
    dismissable-mask
    :close-on-escape="!state.ui.confirm && !isMenuOpen && !isNaming"
    :draggable="false"
    class="app-window"
    @update:visible="value => { if (!value) closeDialog(); }"
  >
    <template #container>
      <div class="window-head">
        <div class="min-w-0">
          <h2 v-if="places.isDrafts" id="people-dialog-title" class="window-title">{{ t('account.computers') }}</h2>
          <template v-else>
            <h2 id="people-dialog-title" class="window-title" :aria-label="t('people.title', { name: openPlace.name })">{{ t('people.menu') }}</h2>
            <p class="truncate text-[13px] text-muted">{{ openPlace.name }}</p>
          </template>
        </div>
        <button id="people-close" type="button" autofocus class="window-icon" :aria-label="t('places.close')" :title="t('places.close')" @click="closeDialog()"><X class="h-4 w-4" aria-hidden="true" /></button>
      </div>

      <div class="window-body">
        <p v-if="problem" role="alert" class="mb-4 text-[13px] text-red-600 dark:text-red-400">{{ problem }}</p>

        <template v-if="!places.isDrafts">
          <section v-if="access.owner" class="window-panel" aria-labelledby="people-invite-title">
            <form @submit.prevent="addInvite">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-3">
                <h3 id="people-invite-title" class="me-auto text-sm font-semibold text-ink">{{ t('people.invite') }}</h3>
                <AccessMenu id="invite-access" :access="invite" :label="t('people.invite')" :disabled="busy === 'invite'" @change="invite = $event; made = null" @open="onMenu" />
              </div>
              <!-- Only the first time: after that the owner has a name here. -->
              <div v-if="me && !me.name" class="mt-3">
                <label for="people-owner-name" class="mb-1.5 block text-[12.5px] text-muted">{{ t('people.yourName') }}</label>
                <input id="people-owner-name" v-model="myName" type="text" maxlength="80" autocomplete="name" class="window-input w-full">
              </div>
              <div v-if="made" class="mt-3">
                <div class="window-copy">
                  <input id="invite-link" readonly :aria-label="t('people.link')" :value="made.link" dir="ltr" @focus="($event.target as HTMLInputElement).select()">
                  <button id="copy-invite-link" type="button" class="round-action is-main" @click="copyText(made.link, t('people.copied'))"><Copy class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('people.copy') }}</span></button>
                </div>
                <p class="mt-2.5 text-[12.5px] text-muted" role="status">{{ t('people.once', { date: date(made.expiresAt) }) }}</p>
              </div>
              <button v-else id="make-invite" type="submit" class="round-action is-main mt-3 w-full" :disabled="!inviter || busy === 'invite'">
                <LoaderCircle v-if="busy === 'invite'" class="h-4 w-4 animate-spin" aria-hidden="true" /><Link2 v-else class="h-4 w-4" aria-hidden="true" /><span>{{ t('people.makeLink') }}</span>
              </button>
            </form>
          </section>

          <p v-if="!team.loaded && busy === 'read'" role="status" class="py-3 text-[13px] text-muted">{{ t('signIn.wait') }}</p>
          <ul id="people" :aria-label="t('people.menu')" :aria-busy="busy === 'read'">
            <li v-for="person in team.people" :key="person.id" :data-person="person.id" class="window-row">
              <span class="window-mark" :style="{ background: gradientOf(person.id) }" aria-hidden="true">{{ avatar(person.name, person.id).initials }}</span>
              <form v-if="isMe(person) && isNaming" class="flex min-w-0 flex-1 items-center gap-1.5" @submit.prevent="saveName" @keydown.esc.stop.prevent="rename(false)">
                <input id="people-name" v-model="myName" type="text" maxlength="80" autocomplete="name" class="window-input min-w-0 flex-1" :aria-label="t('people.yourName')">
                <button id="people-save-name" type="submit" class="window-icon" :aria-label="t('places.save')" :title="t('places.save')" :disabled="!myName.trim() || busy === 'name'"><Check class="h-4 w-4" aria-hidden="true" /></button>
              </form>
              <template v-else>
                <span class="flex min-w-0 flex-1 items-center gap-1">
                  <span class="min-w-0 truncate text-sm font-medium text-ink" :title="person.name">{{ person.name || t('people.you') }}</span>
                  <span v-if="isMe(person) && person.name" class="shrink-0 text-[13px] text-muted">({{ t('people.you') }})</span>
                  <button v-if="isMe(person) && (person.name || !access.owner)" id="people-rename" type="button" class="window-icon is-small" :aria-label="t('people.yourName')" :title="t('people.yourName')" @click="rename(true)"><PenLine class="h-3.5 w-3.5" aria-hidden="true" /></button>
                </span>
                <AccessMenu
                  v-if="access.owner && person.role !== 'owner'"
                  :access="person"
                  :label="t('people.accessOf', { name: person.name })"
                  can-remove
                  :busy="busy === person.id"
                  :disabled="Boolean(busy) && busy !== 'read'"
                  @change="change => run(person.id, () => changePerson(person.id, change))"
                  @remove="askRemove(person)"
                  @open="onMenu"
                />
                <span v-else class="shrink-0 pe-3 text-[13px] text-muted">{{ person.role === 'owner' ? t('people.owner') : accessText(person) }}</span>
              </template>
            </li>
          </ul>

          <ul v-if="access.owner && team.invites.length" id="open-invites" :aria-label="t('people.invites')">
            <li v-for="open in team.invites" :key="open.id" class="window-row">
              <span class="window-mark is-open" aria-hidden="true"><Link2 class="h-4 w-4" /></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-ink">{{ t('people.link') }}</span>
                <span class="block text-[12.5px] text-muted">{{ t('people.until', { access: accessText(open), date: date(open.expiresAt) }) }}</span>
              </span>
              <button type="button" class="window-icon" :aria-label="t('people.end')" :title="t('people.end')" :disabled="busy === open.id" @click="run(open.id, () => endInvite(open.id))"><X class="h-4 w-4" aria-hidden="true" /></button>
            </li>
          </ul>
        </template>

        <p v-if="account.problem" role="alert" class="my-3 px-2 text-[13px] text-red-600 dark:text-red-400">{{ t(account.problem.key, account.problem.vars) }}</p>
        <ConnectedComputers :is-titled="!places.isDrafts" :class="!places.isDrafts && 'mt-3'" />

        <button v-if="!places.isDrafts && !access.owner" id="people-leave" type="button" class="round-action w-full" @click="leave()"><LogOut class="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /><span>{{ t('places.leave') }}</span></button>
      </div>
    </template>
  </Dialog>
</template>
