<!-- The account of someone who signed in (src/app/account.ts): the email, their workspaces, the connected computers, and
     signing out. -->
<script setup lang="ts">
import { computed, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { UserRound } from '@lucide/vue';
import { closeDialog, exportWorkspaceFile, requestConfirm, state } from '../../app/store.ts';
import { account, askDelete, openWorkspace, readAccount, readComputers, removeComputer, signOut, workspaceName } from '../../app/account.ts';
import type { Computer } from '../../app/account.ts';
import { loginCommand } from '../../app/agent-access.ts';
import { addGuestGoals } from '../../app/open-account.ts';
import { person } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';

const visible = computed(() => state.ui.dialog === 'account');
watch(visible, open => {
    if (!open) return;
    Object.assign(account, { unsaved: false, problem: null });
    void readAccount();
    void readComputers();
}, { immediate: true });

const date = (time: number): string => formatDate(time, { day: 'numeric', month: 'long', year: 'numeric' });

function askRemove(computer: Computer): void {
    requestConfirm(t('account.removeTitle', { name: computer.label }), t('account.removeBody'), () => void removeComputer(computer), t('account.remove'));
}

function onVisible(value: boolean): void {
    if (value) return;
    account.tellGuest = false;
    closeDialog();
}

const heading = 'font-semibold text-slate-900 dark:text-neutral-100';
const list = 'mt-1.5 divide-y divide-slate-200 dark:divide-neutral-700 rounded-xl border border-slate-200 dark:border-neutral-700';
</script>

<template>
  <Dialog
    id="account-modal"
    aria-labelledby="account-modal-title"
    :visible="visible"
    modal
    :close-on-escape="!state.ui.confirm"
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-sm"
    :close-button-props="{ id: 'account-modal-close', 'aria-label': t('account.close'), severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
          <UserRound class="w-4 h-4" aria-hidden="true" />
        </div>
        <h2 id="account-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">{{ t('account.title') }}</h2>
      </div>
    </template>

    <div class="space-y-4 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
      <p id="account-email" class="break-all font-medium text-slate-900 dark:text-neutral-100">{{ person?.email }}</p>

      <p v-if="account.tellGuest" id="account-guest-note" role="status" class="rounded-lg bg-indigo-50 dark:bg-indigo-950/60 px-3 py-2 text-slate-800 dark:text-neutral-100">{{ t('account.guestNote') }}</p>
      <div v-if="account.guestLater" id="account-guest-later" class="rounded-lg bg-amber-50 dark:bg-amber-950/60 px-3 py-2 text-slate-800 dark:text-neutral-100">
        <p>{{ t('account.guestLater') }}</p>
        <Button type="button" size="small" severity="secondary" class="mt-2" :label="t('signIn.tryAgain')" @click="addGuestGoals(person!.id)" />
      </div>

      <section v-if="account.workspaces.length > 1" aria-labelledby="account-workspaces-title">
        <h3 id="account-workspaces-title" :class="heading">{{ t('account.workspaces') }}</h3>
        <ul id="account-workspaces" :class="list">
          <li v-for="workspace in account.workspaces" :key="workspace.id" class="flex items-center justify-between gap-2 px-3 py-2">
            <span class="min-w-0 break-words font-medium text-slate-900 dark:text-neutral-100">{{ workspaceName(workspace) }}</span>
            <span v-if="workspace.id === person?.workspace" class="shrink-0 py-1.5">{{ t('account.isOpen') }}</span>
            <Button v-else type="button" size="small" severity="secondary" :label="t('account.open')" class="shrink-0" :aria-label="`${t('account.open')}: ${workspaceName(workspace)}`" :disabled="account.working" @click="openWorkspace(workspace)" />
          </li>
        </ul>
      </section>

      <section aria-labelledby="account-computers-title">
        <h3 id="account-computers-title" :class="heading">{{ t('account.computers') }}</h3>
        <ul v-if="account.computers?.length" id="account-computers" :class="list">
          <li v-for="computer in account.computers" :key="computer.id" class="flex items-center justify-between gap-2 px-3 py-2">
            <div class="min-w-0">
              <p class="break-words font-medium text-slate-900 dark:text-neutral-100">{{ computer.label }}</p>
              <p class="text-[11px]">{{ t('account.used', { since: date(computer.createdAt), used: date(computer.lastUsedAt) }) }}</p>
            </div>
            <Button type="button" size="small" severity="danger" text :label="t('account.remove')" class="shrink-0" :aria-label="`${t('account.remove')}: ${computer.label}`" @click="askRemove(computer)" />
          </li>
        </ul>
        <template v-if="account.computers">
          <p class="mt-1.5">{{ t('account.command') }}</p>
          <code id="account-command" class="mt-1 block overflow-x-auto whitespace-nowrap rounded bg-slate-100 dark:bg-neutral-800 px-1.5 py-1 font-mono text-[11px]">{{ loginCommand }}</code>
        </template>
      </section>

      <p v-if="account.problem" role="alert" class="text-red-600 dark:text-red-400">{{ t(account.problem.key, account.problem.vars) }}</p>
      <div v-if="account.unsaved" id="sign-out-unsaved" role="alert" class="rounded-lg bg-amber-50 dark:bg-amber-950/60 px-3 py-2 text-slate-800 dark:text-neutral-100">
        <p>{{ t('signOut.unsaved') }}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="small" severity="secondary" :label="t('guest.downloadCopy')" @click="exportWorkspaceFile()" />
          <Button id="sign-out-anyway" type="button" size="small" severity="danger" :label="t('signOut.anyway')" :loading="account.working" @click="signOut({ anyway: true })" />
        </div>
      </div>
    </div>

    <template #footer>
      <div class="w-full flex flex-wrap items-center justify-between gap-2">
        <Button id="account-delete" type="button" severity="danger" text size="small" class="-ml-2" :label="t('delete.action')" @click="askDelete()" />
        <Button id="sign-out" type="button" size="small" severity="secondary" :label="t('signOut.action')" :loading="account.working" @click="signOut()" />
      </div>
    </template>
  </Dialog>
</template>
