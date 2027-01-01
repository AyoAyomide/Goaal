<!-- The people in the open workspace (src/app/workspace-people.ts): their access, which the owner can change, invites, and
     your own name. In Drafts they see everything too. The second tab has your own computers and apps. A guest signs in first. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Check, Copy, Laptop, Link2, LoaderCircle, LogIn, LogOut, PenLine, Users, X } from '@lucide/vue';
import { access } from '../../app/access.ts';
import { account } from '../../app/account.ts';
import { gradientOf } from '../../app/colors.ts';
import { askLeave, openPlace, placeName, places } from '../../app/places.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { closeDialog, copyText, requestConfirm, state } from '../../app/store.ts';
import { changePerson, endInvite, lastName, makeInvite, readTeam, removePerson, team } from '../../app/workspace-people.ts';
import type { WorkspacePerson } from '../../app/workspace-people.ts';
import { accessText, workspaceInviteLink } from '../../app/workspace-invite.ts';
import { avatar } from '../../chat-posts.ts';
import { person as user, pollEvery } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';
import AccessMenu from './AccessMenu.vue';
import ConnectedComputers from './ConnectedComputers.vue';

const visible = computed(() => state.ui.dialog === 'people');
const problem = ref('');
const busy = ref('');
// The first question for the people. Nothing has to wait for it.
const isReading = ref(false);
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

type TabName = 'people' | 'computers';
const tabs = [{ name: 'people', label: 'people.menu' }, { name: 'computers', label: 'connected.title' }] as const;
const name = computed(() => placeName(openPlace.value));
const tab = ref<TabName>('people');
function onTabKey(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    tab.value = event.key === 'Home' ? 'people' : event.key === 'End' ? 'computers' : tab.value === 'people' ? 'computers' : 'people';
    void nextTick(() => document.getElementById(`people-tab-${tab.value}`)?.focus());
}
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
    tab.value = 'people';
    if (!user) return;
    invite.value = { read: true, write: true };
    myName.value = me.value?.name || lastName();
    // Not over what someone typed while this was on its way.
    isReading.value = true;
    readTeam().then(() => { myName.value ||= me.value?.name ?? ''; }, (error: Error) => { problem.value = error.message; }).finally(() => { isReading.value = false; });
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
    position="top"
    class="app-window has-tabs"
    @update:visible="value => { if (!value) closeDialog(); }"
  >
    <template #container>
      <div class="window-head">
        <div class="min-w-0">
          <h2 id="people-dialog-title" class="window-title truncate" :title="name" :aria-label="t('people.title', { name })">{{ name }}</h2>
        </div>
        <button id="people-close" type="button" autofocus class="window-icon" :aria-label="t('places.close')" :title="t('places.close')" @click="closeDialog()"><X class="h-4 w-4" aria-hidden="true" /></button>
      </div>

      <div role="tablist" class="window-tabs" :aria-label="name" @keydown="onTabKey">
        <button
          v-for="one in tabs"
          :id="`people-tab-${one.name}`"
          :key="one.name"
          type="button"
          role="tab"
          :aria-selected="tab === one.name"
          :aria-controls="`people-panel-${one.name}`"
          :tabindex="tab === one.name ? 0 : -1"
          @click="tab = one.name"
        >
          <component :is="one.name === 'people' ? Users : Laptop" class="h-4 w-4 shrink-0 max-sm:hidden" aria-hidden="true" /><span class="truncate">{{ t(one.label) }}</span>
        </button>
      </div>

      <div class="window-body">
        <div v-show="tab === 'people'" id="people-panel-people" role="tabpanel" aria-labelledby="people-tab-people">
          <p v-if="problem" role="alert" class="mb-4 text-[13px] text-red-600 dark:text-red-400">{{ problem }}</p>
          <section v-if="!user" class="window-panel" aria-labelledby="people-guest-title">
            <h3 id="people-guest-title" class="text-sm font-semibold text-ink">{{ t('people.invite') }}</h3>
            <p id="people-guest-note" class="mt-1 text-[13px] leading-relaxed text-muted">{{ t('people.signIn') }}</p>
            <button v-if="canSignIn" id="people-sign-in" type="button" class="round-action is-main mt-3 w-full" @click="closeDialog(); openSignIn()"><LogIn class="h-4 w-4" aria-hidden="true" /><span>{{ t('signIn.title') }}</span></button>
          </section>
          <section v-else-if="access.owner" class="window-panel" aria-labelledby="people-invite-title">
            <form @submit.prevent="addInvite">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-3">
                <h3 id="people-invite-title" class="me-auto text-sm font-semibold text-ink">{{ t('people.invite') }}</h3>
                <AccessMenu id="invite-access" :access="invite" :label="t('people.invite')" :disabled="busy === 'invite'" @change="invite = $event; made = null" @open="onMenu" />
              </div>
              <p v-if="places.isDrafts && invite.read" id="invite-drafts-note" class="mt-2.5 text-[13px] leading-relaxed text-muted">{{ t('people.draftsNote') }}</p>
              <!-- Only the first time: after that the owner has a name here. -->
              <div v-if="me && !me.name" class="mt-3">
                <label for="people-owner-name" class="mb-1.5 block text-[12.5px] text-muted">{{ t('invite.yourName') }}</label>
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

          <p v-if="!team.loaded && isReading" role="status" class="py-3 text-[13px] text-muted">{{ t('signIn.wait') }}</p>
          <ul v-if="user" id="people" :aria-label="t('people.menu')" :aria-busy="isReading">
            <li v-for="person in team.people" :key="person.id" :data-person="person.id" class="window-row">
              <span class="window-mark" :style="{ background: gradientOf(person.id) }" aria-hidden="true">{{ avatar(person.name, person.id).initials }}</span>
              <form v-if="isMe(person) && isNaming" class="flex min-w-0 flex-1 items-center gap-1.5" @submit.prevent="saveName" @keydown.esc.stop.prevent="rename(false)">
                <input id="people-name" v-model="myName" type="text" maxlength="80" autocomplete="name" class="window-input min-w-0 flex-1" :aria-label="t('invite.yourName')">
                <button id="people-save-name" type="submit" class="window-icon" :aria-label="t('places.save')" :title="t('places.save')" :disabled="!myName.trim() || busy === 'name'"><Check class="h-4 w-4" aria-hidden="true" /></button>
              </form>
              <template v-else>
                <span class="flex min-w-0 flex-1 items-center gap-1">
                  <span class="min-w-0 truncate text-sm font-medium text-ink" :title="person.name">{{ person.name || t('people.you') }}</span>
                  <span v-if="isMe(person) && person.name" class="shrink-0 text-[13px] text-muted">({{ t('people.you') }})</span>
                  <button v-if="isMe(person) && (person.name || !access.owner)" id="people-rename" type="button" class="window-icon is-small" :aria-label="t('invite.yourName')" :title="t('invite.yourName')" @click="rename(true)"><PenLine class="h-3.5 w-3.5" aria-hidden="true" /></button>
                </span>
                <AccessMenu
                  v-if="access.owner && person.role !== 'owner'"
                  :access="person"
                  :label="t('people.accessOf', { name: person.name })"
                  can-remove
                  :busy="busy === person.id"
                  :disabled="Boolean(busy)"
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

          <button v-if="!access.owner" id="people-leave" type="button" class="round-action mt-4 w-full" @click="leave()"><LogOut class="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /><span class="min-w-0 truncate">{{ t('places.leave', { name }) }}</span></button>
        </div>

        <div v-show="tab === 'computers'" id="people-panel-computers" role="tabpanel" aria-labelledby="people-tab-computers">
          <p v-if="account.problem" role="alert" class="my-3 px-2 text-[13px] text-red-600 dark:text-red-400">{{ t(account.problem.key, account.problem.vars) }}</p>
          <ConnectedComputers in-place @open="onMenu" />
        </div>
      </div>
    </template>
  </Dialog>
</template>
