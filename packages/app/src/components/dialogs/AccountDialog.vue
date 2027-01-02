<!-- The account of someone who signed in (src/app/account.ts): the email, signing out, and deleting it. -->
<script setup lang="ts">
import { computed, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { LoaderCircle, LogOut, X } from '@lucide/vue';
import { closeDialog, state } from '../../app/store.ts';
import { account, askDelete, downloadUnsaved, readAccount, signOut, workspaceName } from '../../app/account.ts';
import { gradientOf } from '../../app/colors.ts';
import { hasPlaces, openPlaceById, placeNameOf, places } from '../../app/places.ts';
import { guest } from '../../app/guest.ts';
import { addGuestGoals } from '../../app/open-account.ts';
import { person } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';
import ConnectedComputers from './ConnectedComputers.vue';

// The place of unsaved changes.
const nameOf = (id: string): string => placeNameOf(id) ?? t(id === person!.drafts ? 'places.drafts' : 'places.unknown');
const visible = computed(() => state.ui.dialog === 'account');
watch(visible, open => {
    if (!open) return;
    Object.assign(account, { unsaved: false, problem: null });
    void readAccount();
}, { immediate: true });

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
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
    class="app-window"
    @update:visible="onVisible"
  >
    <template #container>
      <div class="window-head">
        <div class="flex min-w-0 items-center gap-3.5">
          <span class="window-mark is-large" :style="{ background: gradientOf(person?.id ?? '') }" aria-hidden="true">{{ person?.email.charAt(0).toUpperCase() }}</span>
          <div class="min-w-0">
            <h2 id="account-modal-title" class="window-title">{{ t('account.title') }}</h2>
            <p id="account-email" class="break-all text-[13px] text-muted">{{ person?.email }}</p>
          </div>
        </div>
        <button id="account-modal-close" type="button" autofocus class="window-icon" :aria-label="t('account.close')" :title="t('account.close')" @click="closeDialog()"><X class="h-4 w-4" aria-hidden="true" /></button>
      </div>

      <div class="window-body">
        <div v-if="account.guestLater" id="account-guest-later" class="window-note">
          <p>{{ t('account.guestLater') }}</p>
          <button type="button" class="round-action mt-3" @click="addGuestGoals(person!.id)">{{ t('signIn.tryAgain') }}</button>
        </div>

        <!-- Other servers have the overview: PlaceOverview.vue. -->
        <section v-if="guest.workspaces === false && account.workspaces.length > 1" class="window-panel" aria-labelledby="account-workspaces-title">
          <h3 id="account-workspaces-title" class="text-sm font-semibold text-ink">{{ t('account.workspaces') }}</h3>
          <ul id="account-workspaces" class="mt-1">
            <li v-for="workspace in account.workspaces" :key="workspace.id" class="flex min-h-11 items-center justify-between gap-2">
              <span class="min-w-0 break-words text-sm text-ink">{{ workspaceName(workspace) }}</span>
              <span v-if="workspace.id === person?.workspace" class="shrink-0 text-[13px] text-muted">{{ t('account.isOpen') }}</span>
              <button v-else type="button" class="round-action" :aria-label="`${t('account.open')}: ${workspaceName(workspace)}`" :disabled="places.working" @click="openPlaceById(workspace.id)">{{ t('account.open') }}</button>
            </li>
          </ul>
        </section>

        <!-- With workspaces, this is in the People window: PeopleDialog.vue. -->
        <ConnectedComputers v-if="!hasPlaces" />

        <p v-if="account.problem" role="alert" class="my-3 px-2 text-[13px] text-red-600 dark:text-red-400">{{ t(account.problem.key, account.problem.vars) }}</p>
        <div v-if="account.unsaved" id="sign-out-unsaved" role="alert" class="window-note">
          <p>{{ t('signOut.unsaved') }}</p>
          <div class="mt-3 flex flex-wrap gap-2">
            <button v-for="id in account.unsavedIn" :key="id" type="button" class="round-action max-w-full" :data-download="id" @click="downloadUnsaved(id, nameOf(id))"><span class="truncate">{{ id === person!.workspace && account.unsavedIn.length === 1 ? t('guest.downloadCopy') : t('signOut.copyOf', { name: nameOf(id) }) }}</span></button>
            <button id="sign-out-anyway" type="button" class="round-action is-danger" :disabled="account.working" @click="signOut({ anyway: true })">{{ t('signOut.anyway') }}</button>
          </div>
        </div>

        <button id="sign-out" type="button" class="round-action w-full" :disabled="account.working" @click="signOut()">
          <LoaderCircle v-if="account.working" class="h-4 w-4 animate-spin" aria-hidden="true" /><LogOut v-else class="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" /><span>{{ t('signOut.action') }}</span>
        </button>
        <button id="account-delete" type="button" class="window-quiet" @click="askDelete()">{{ t('delete.action') }}</button>
      </div>
    </template>
  </Dialog>
</template>
