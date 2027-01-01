<!-- An invite to a workspace, inside the card of StartPage.vue: see src/app/workspace-invite.ts. -->
<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { accessText, closeWorkspaceInvite, invitedTo, joinWorkspace, workspaceInvite } from '../../app/workspace-invite.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { person } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';

const title = ref<HTMLElement | null>(null);
onMounted(() => title.value?.focus());
watch(() => workspaceInvite.over, () => title.value?.focus());

const paragraph = 'mt-2 text-sm text-muted leading-relaxed text-balance break-words';
</script>

<template>
  <h2 id="start-page-title" ref="title" tabindex="-1" class="mt-6 break-words font-display text-xl font-bold tracking-tight text-balance outline-none">{{ workspaceInvite.info ? t('invite.title', { name: invitedTo(workspaceInvite.info) }) : t('invite.any') }}</h2>
  <template v-if="workspaceInvite.over">
    <p id="invite-over" role="alert" :class="paragraph">{{ t('invite.over') }}</p>
    <Button id="invite-close" type="button" class="mt-8 w-full" severity="secondary" :label="t('signIn.goOn')" @click="closeWorkspaceInvite()" />
  </template>
  <template v-else>
    <template v-if="workspaceInvite.info">
      <p id="invite-from" :class="paragraph">{{ t('invite.from', { name: workspaceInvite.info.from }) }}</p>
      <p id="invite-access" :class="paragraph">{{ t('invite.access', { access: accessText(workspaceInvite.info) }) }}</p>
    </template>
    <form v-if="person" class="mt-6 text-start" @submit.prevent="joinWorkspace()">
      <label for="invite-name" class="mb-1 block text-xs font-medium text-ink">{{ t('invite.yourName') }}</label>
      <InputText id="invite-name" v-model="workspaceInvite.name" maxlength="80" autocomplete="name" class="w-full" />
      <Button id="invite-join" type="submit" class="mt-4 w-full" :label="t('invite.join')" :disabled="!workspaceInvite.name.trim() || !workspaceInvite.info" :loading="workspaceInvite.busy" />
    </form>
    <template v-else>
      <p :class="paragraph">{{ canSignIn ? t('invite.signIn') : t('places.signIn') }}</p>
      <Button v-if="canSignIn" id="invite-sign-in" type="button" class="mt-8 w-full" :label="t('signIn.title')" @click="openSignIn()" />
    </template>
    <p v-if="workspaceInvite.problem" role="alert" class="mt-3 text-xs text-red-600 dark:text-red-400">{{ workspaceInvite.problem }}</p>
    <Button id="invite-not-now" type="button" class="mt-3 w-full" severity="secondary" text :label="t('invite.notNow')" :disabled="workspaceInvite.busy" @click="closeWorkspaceInvite()" />
  </template>
</template>
