<!-- The people in the open workspace (src/app/workspace-people.ts): their access, which the owner can change, invites, and
     your own name. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Check, Copy, Link2, LoaderCircle, LogOut, PenLine, X } from '@lucide/vue';
import { access } from '../../app/access.ts';
import { gradientOf } from '../../app/colors.ts';
import { askLeave, openPlace } from '../../app/places.ts';
import { closeDialog, copyText, requestConfirm, state } from '../../app/store.ts';
import { changePerson, endInvite, lastName, makeInvite, readTeam, removePerson, team } from '../../app/workspace-people.ts';
import type { WorkspacePerson } from '../../app/workspace-people.ts';
import { accessText, workspaceInviteLink } from '../../app/workspace-invite.ts';
import { avatar } from '../../chat-posts.ts';
import { pollEvery } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';
import AccessMenu from './AccessMenu.vue';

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
    class="people-dialog"
    @update:visible="value => { if (!value) closeDialog(); }"
  >
    <template #container>
      <div class="people-head">
        <div class="min-w-0">
          <h2 id="people-dialog-title" class="people-title" :aria-label="t('people.title', { name: openPlace.name })">{{ t('people.menu') }}</h2>
          <p class="truncate text-[13px] text-muted">{{ openPlace.name }}</p>
        </div>
        <button id="people-close" type="button" autofocus class="people-icon" :aria-label="t('places.close')" :title="t('places.close')" @click="closeDialog()"><X class="h-4 w-4" aria-hidden="true" /></button>
      </div>

      <div class="people-body">
        <p v-if="problem" role="alert" class="mb-4 text-[13px] text-red-600 dark:text-red-400">{{ problem }}</p>

        <section v-if="access.owner" class="people-invite" aria-labelledby="people-invite-title">
          <form @submit.prevent="addInvite">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-3">
              <h3 id="people-invite-title" class="me-auto text-sm font-semibold text-ink">{{ t('people.invite') }}</h3>
              <AccessMenu id="invite-access" :access="invite" :label="t('people.invite')" :disabled="busy === 'invite'" @change="invite = $event; made = null" @open="onMenu" />
            </div>
            <!-- Only the first time: after that the owner has a name here. -->
            <div v-if="me && !me.name" class="mt-3">
              <label for="people-owner-name" class="mb-1.5 block text-[12.5px] text-muted">{{ t('people.yourName') }}</label>
              <input id="people-owner-name" v-model="myName" type="text" maxlength="80" autocomplete="name" class="people-input w-full">
            </div>
            <div v-if="made" class="mt-3">
              <div class="people-link">
                <input id="invite-link" readonly :aria-label="t('people.link')" :value="made.link" dir="ltr" @focus="($event.target as HTMLInputElement).select()">
                <button id="copy-invite-link" type="button" class="overview-action is-main" @click="copyText(made.link, t('people.copied'))"><Copy class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('people.copy') }}</span></button>
              </div>
              <p class="mt-2.5 text-[12.5px] text-muted" role="status">{{ t('people.once', { date: date(made.expiresAt) }) }}</p>
            </div>
            <button v-else id="make-invite" type="submit" class="overview-action is-main mt-3 w-full" :disabled="!inviter || busy === 'invite'">
              <LoaderCircle v-if="busy === 'invite'" class="h-4 w-4 animate-spin" aria-hidden="true" /><Link2 v-else class="h-4 w-4" aria-hidden="true" /><span>{{ t('people.makeLink') }}</span>
            </button>
          </form>
        </section>

        <p v-if="!team.loaded && busy === 'read'" role="status" class="py-3 text-[13px] text-muted">{{ t('signIn.wait') }}</p>
        <ul id="people" :aria-label="t('people.menu')" :aria-busy="busy === 'read'">
          <li v-for="person in team.people" :key="person.id" :data-person="person.id" class="people-row">
            <span class="people-mark" :style="{ background: gradientOf(person.id) }" aria-hidden="true">{{ avatar(person.name, person.id).initials }}</span>
            <form v-if="isMe(person) && isNaming" class="flex min-w-0 flex-1 items-center gap-1.5" @submit.prevent="saveName" @keydown.esc.stop.prevent="rename(false)">
              <input id="people-name" v-model="myName" type="text" maxlength="80" autocomplete="name" class="people-input min-w-0 flex-1" :aria-label="t('people.yourName')">
              <button id="people-save-name" type="submit" class="people-icon" :aria-label="t('places.save')" :title="t('places.save')" :disabled="!myName.trim() || busy === 'name'"><Check class="h-4 w-4" aria-hidden="true" /></button>
            </form>
            <template v-else>
              <span class="flex min-w-0 flex-1 items-center gap-1">
                <span class="min-w-0 truncate text-sm font-medium text-ink" :title="person.name">{{ person.name || t('people.you') }}</span>
                <span v-if="isMe(person) && person.name" class="shrink-0 text-[13px] text-muted">({{ t('people.you') }})</span>
                <button v-if="isMe(person) && (person.name || !access.owner)" id="people-rename" type="button" class="people-icon is-small" :aria-label="t('people.yourName')" :title="t('people.yourName')" @click="rename(true)"><PenLine class="h-3.5 w-3.5" aria-hidden="true" /></button>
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
          <li v-for="open in team.invites" :key="open.id" class="people-row">
            <span class="people-mark is-open" aria-hidden="true"><Link2 class="h-4 w-4" /></span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-ink">{{ t('people.link') }}</span>
              <span class="block text-[12.5px] text-muted">{{ t('people.until', { access: accessText(open), date: date(open.expiresAt) }) }}</span>
            </span>
            <button type="button" class="people-icon" :aria-label="t('people.end')" :title="t('people.end')" :disabled="busy === open.id" @click="run(open.id, () => endInvite(open.id))"><X class="h-4 w-4" aria-hidden="true" /></button>
          </li>
        </ul>

        <button v-if="!access.owner" id="people-leave" type="button" class="overview-action mt-4 w-full" @click="leave()"><LogOut class="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /><span>{{ t('places.leave') }}</span></button>
      </div>
    </template>
  </Dialog>
</template>

<style>
.p-dialog.people-dialog { display: flex; flex-direction: column; width: calc(100vw - 1.5rem); max-width: 29rem; max-height: min(44rem, calc(100dvh - 2rem)); overflow: hidden; border: 0; border-radius: 26px; color: var(--ink-primary); background: var(--surface-card); box-shadow: 0 0 0 1px var(--border-subtle), 0 40px 80px -24px rgba(8, 14, 11, .5); }
.people-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 22px 20px 16px 24px; }
[dir="rtl"] .people-head { padding: 22px 24px 16px 20px; }
.people-title { font: 600 1.5rem/1.25 var(--font-display); letter-spacing: var(--tracking-display); color: var(--ink-primary); }
.people-body { min-height: 0; overflow-y: auto; padding: 0 16px 16px; }
.people-invite { margin-bottom: 10px; padding: 14px; border-radius: 18px; background: var(--surface-canvas); box-shadow: 0 0 0 1px var(--border-subtle) inset; }
.people-invite .overview-action:disabled { opacity: .45; }
.people-row { display: flex; align-items: center; gap: 12px; min-height: 58px; padding: 8px; }
.people-mark { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 38px; height: 38px; border-radius: 50%; font: 700 .8125rem/1 var(--font-display); color: #FFFFFF; text-shadow: 0 1px 1px rgba(0, 0, 0, .25); box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset; }
.people-mark.is-open { color: var(--ink-muted); text-shadow: none; box-shadow: none; border: 1.5px dashed var(--border-strong); }
.people-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 34px; height: 34px; border-radius: 50%; color: var(--ink-muted); transition: background var(--duration-fast), color var(--duration-fast); }
.people-icon.is-small { width: 28px; height: 28px; }
.people-icon:hover:not(:disabled) { color: var(--ink-primary); background: var(--surface-subtle); }
.people-icon:disabled { opacity: .45; }
.people-icon:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.people-input { height: 38px; padding: 0 14px; border-radius: 12px; font-size: 14px; color: var(--ink-primary); background: var(--surface-card); box-shadow: 0 0 0 1px var(--border-strong) inset; outline: none; }
.people-input:focus { box-shadow: 0 0 0 2px var(--accent-primary) inset; }
.people-link { display: flex; align-items: center; gap: 6px; padding: 4px; border-radius: 999px; background: var(--surface-card); box-shadow: 0 0 0 1px var(--border-strong) inset; }
.people-link input { flex: 1; min-width: 0; padding-inline: 14px 4px; font: 400 12px/1 var(--font-mono); color: var(--ink-primary); background: none; outline: none; text-overflow: ellipsis; }
.people-link:focus-within { box-shadow: 0 0 0 2px var(--accent-primary) inset; }
.people-link .overview-action { height: 34px; }
/* 16px, or an iPhone zooms in. */
@media (hover: none) { .people-input { font-size: 16px; } }
</style>
