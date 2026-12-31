<!-- The people in the open workspace (src/app/workspace-people.ts): their access, which the owner can change, invites, and
     your own name. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { access } from '../../app/access.ts';
import { askLeave, openPlace } from '../../app/places.ts';
import { closeDialog, copyText, requestConfirm, state } from '../../app/store.ts';
import { changePerson, endInvite, lastName, makeInvite, readTeam, removePerson, team } from '../../app/workspace-people.ts';
import type { WorkspacePerson } from '../../app/workspace-people.ts';
import { accessText, workspaceInviteLink } from '../../app/workspace-invite.ts';
import { avatar } from '../../chat-posts.ts';
import { pollEvery } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'people');
const problem = ref('');
const busy = ref('');
const me = computed(() => team.people.find(({ id }) => id === team.me));
const myName = ref('');
const invite = ref({ read: true, write: true });
const made = ref<{ link: string; expiresAt: string } | null>(null);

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
    problem.value = '';
    invite.value = { read: true, write: true };
    void run('read', readTeam).then(() => { myName.value = me.value?.name || lastName(); });
    timer = setInterval(() => { if (!busy.value && !document.hidden) void readTeam().catch(() => {}); }, pollEvery(3000));
}, { immediate: true });
onBeforeUnmount(() => clearInterval(timer));

function toggle(person: WorkspacePerson, what: 'read' | 'write', event: Event): void {
    const box = event.target as HTMLInputElement;
    const on = box.checked;
    // It shows what the server said, not what was clicked.
    box.checked = person[what];
    void run(`${person.id} ${what}`, () => changePerson(person.id, { [what]: on }));
}

function askRemove(person: WorkspacePerson): void {
    requestConfirm(t('people.removeTitle', { name: person.name }), t('people.removeBody'), () => void run(person.id, () => removePerson(person.id)), t('people.remove'));
}

function saveName(): void {
    const name = myName.value.trim();
    if (name && name !== me.value?.name) void run('name', () => changePerson(team.me, { name }));
}

async function addInvite(): Promise<void> {
    const name = myName.value.trim();
    if (!name || (!invite.value.read && !invite.value.write)) return;
    made.value = null;
    await run('invite', async () => {
        const { code, expiresAt } = await makeInvite({ ...invite.value, name });
        made.value = { link: workspaceInviteLink(code), expiresAt };
    });
}

// The question about leaving is on top of this dialog, and then the page closes.
function leave(): void { closeDialog(); askLeave(); }

const heading = 'font-semibold text-ink';
const box = 'h-4 w-4 accent-emerald-600';
const check = 'inline-flex min-h-7 items-center gap-1.5';
</script>

<template>
  <Dialog
    id="people-dialog"
    aria-labelledby="people-dialog-title"
    :visible="visible"
    modal
    dismissable-mask
    :close-on-escape="!state.ui.confirm"
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-md"
    :close-button-props="{ 'aria-label': t('places.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="value => { if (!value) closeDialog(); }"
  >
    <template #header>
      <h2 id="people-dialog-title" class="min-w-0 break-words text-sm font-semibold text-ink">{{ t('people.title', { name: openPlace.name }) }}</h2>
    </template>
    <div class="space-y-5 text-xs leading-relaxed text-muted">
      <p v-if="problem" role="alert" class="text-red-600 dark:text-red-400">{{ problem }}</p>
      <section :aria-busy="busy === 'read'">
        <p v-if="!team.loaded && busy === 'read'" role="status">{{ t('signIn.wait') }}</p>
        <ul id="people" class="divide-y divide-line rounded-xl border border-line">
          <li v-for="person in team.people" :key="person.id" :data-person="person.id" class="px-3 py-2.5">
            <div class="flex items-center gap-2.5">
              <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-semibold text-white" aria-hidden="true">{{ avatar(person.name, person.id).initials }}</span>
              <span class="min-w-0 flex-1">
                <span class="break-words font-medium text-ink">{{ person.name || t('people.you') }}</span>
                <span v-if="isMe(person) && person.name"> ({{ t('people.you') }})</span>
              </span>
              <span v-if="person.role === 'owner'" class="shrink-0">{{ t('people.owner') }}</span>
              <span v-else-if="!access.owner" class="shrink-0">{{ accessText(person) }}</span>
              <Button v-else type="button" size="small" severity="danger" text class="shrink-0" :label="t('people.remove')" :aria-label="`${t('people.remove')}: ${person.name}`" :loading="busy === person.id" @click="askRemove(person)" />
            </div>
            <fieldset v-if="access.owner && person.role !== 'owner'" class="mt-1 flex flex-wrap gap-x-5 ps-9" :disabled="Boolean(busy)">
              <legend class="sr-only">{{ t('people.accessOf', { name: person.name }) }}</legend>
              <!-- The last one stays on: without both, the person has no place here. -->
              <label :class="check"><input type="checkbox" data-access="read" :class="box" :checked="person.read" :disabled="person.read && !person.write" @change="toggle(person, 'read', $event)">{{ t('access.read') }}</label>
              <label :class="check"><input type="checkbox" data-access="write" :class="box" :checked="person.write" :disabled="person.write && !person.read" @change="toggle(person, 'write', $event)">{{ t('access.write') }}</label>
            </fieldset>
          </li>
        </ul>
        <p v-if="access.owner && team.people.length > 1" class="mt-1.5 text-[11px]">{{ t('people.keepOne') }}</p>
      </section>

      <form v-if="me && (me.name || !access.owner)" class="flex items-end gap-2" @submit.prevent="saveName">
        <div class="min-w-0 flex-1">
          <label for="people-name" class="mb-1 block" :class="heading">{{ t('people.yourName') }}</label>
          <InputText id="people-name" v-model="myName" maxlength="80" autocomplete="name" class="w-full" size="small" />
        </div>
        <Button id="people-save-name" type="submit" size="small" severity="secondary" :label="t('places.save')" :disabled="!myName.trim() || myName.trim() === me.name" :loading="busy === 'name'" />
      </form>

      <section v-if="access.owner" aria-labelledby="people-invite-title">
        <h3 id="people-invite-title" :class="heading">{{ t('people.invite') }}</h3>
        <form class="mt-1.5 space-y-2.5" @submit.prevent="addInvite">
          <!-- Only the first time: after that the owner has a name here. -->
          <div v-if="me && !me.name">
            <label for="people-owner-name" class="mb-1 block text-ink">{{ t('people.yourName') }}</label>
            <InputText id="people-owner-name" v-model="myName" maxlength="80" autocomplete="name" class="w-full" size="small" />
          </div>
          <div class="flex flex-wrap gap-x-5">
            <label :class="check"><input id="invite-read" v-model="invite.read" type="checkbox" :class="box" :disabled="invite.read && !invite.write">{{ t('access.read') }}</label>
            <label :class="check"><input id="invite-write" v-model="invite.write" type="checkbox" :class="box" :disabled="invite.write && !invite.read">{{ t('access.write') }}</label>
          </div>
          <p v-if="!invite.read" role="status">{{ t('people.writeOnly') }}</p>
          <Button id="make-invite" type="submit" size="small" :label="t('people.makeLink')" :disabled="!myName.trim()" :loading="busy === 'invite'" />
        </form>
        <div v-if="made" class="mt-3 rounded-xl bg-subtle p-3">
          <label for="invite-link" class="mb-1 block font-medium text-ink">{{ t('people.link') }}</label>
          <div class="flex gap-2">
            <input id="invite-link" readonly :value="made.link" dir="ltr" class="min-w-0 flex-1 rounded-lg border border-line bg-card px-2 py-1.5 font-mono text-[11px] text-ink" @focus="($event.target as HTMLInputElement).select()">
            <Button id="copy-invite-link" type="button" size="small" severity="secondary" class="shrink-0" :label="t('people.copy')" @click="copyText(made.link, t('people.copied'))" />
          </div>
          <p class="mt-1.5">{{ t('people.once', { date: date(made.expiresAt) }) }}</p>
        </div>
      </section>

      <section v-if="access.owner && team.invites.length" aria-labelledby="people-invites-title">
        <h3 id="people-invites-title" :class="heading">{{ t('people.invites') }}</h3>
        <ul id="open-invites" class="mt-1.5 divide-y divide-line rounded-xl border border-line">
          <li v-for="open in team.invites" :key="open.id" class="flex items-center justify-between gap-2 px-3 py-1.5">
            <span class="min-w-0">{{ t('people.until', { access: accessText(open), date: date(open.expiresAt) }) }}</span>
            <Button type="button" size="small" severity="danger" text class="shrink-0" :label="t('people.end')" :loading="busy === open.id" @click="run(open.id, () => endInvite(open.id))" />
          </li>
        </ul>
      </section>

      <Button v-if="!access.owner" id="people-leave" type="button" size="small" severity="danger" text class="-ms-2" :label="t('places.leave')" @click="leave()" />
    </div>
  </Dialog>
</template>
