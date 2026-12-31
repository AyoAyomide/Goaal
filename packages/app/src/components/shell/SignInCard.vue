<!-- Everything about signing in, inside the card of StartPage.vue: the forms, what the links in the emails open, the
     approval of a computer, and deleting the account. src/app/sign-in.ts says which one shows. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { account, afterDeleteProof, deleteAccount, deleting, signOut } from '../../app/account.ts';
import { allowComputer, approveComputer, computer, lookUp, refuseComputer, showComputer } from '../../app/connect-computer.ts';
import { leave, openAccount, opening, openWithoutGuest } from '../../app/open-account.ts';
import { readSession } from '../../app/session.ts';
import { next } from '../../app/sign-in-address.ts';
import type { Why } from '../../app/sign-in-address.ts';
import {
  canSignIn, closeSignIn, confirmAgain, goGoogle, goOpenId, loadWays, reopen, sendAgain, show, signIn, submitForgot, submitNewPassword, submitSignIn, submitSignUp,
} from '../../app/sign-in.ts';
import { exportWorkspaceFile } from '../../app/store.ts';
import { isGuest, person } from '../../local-api.ts';
import { formatDate, t } from '../../i18n/index.ts';

const root = ref<HTMLElement | null>(null);
const email = ref(signIn.email);
const password = ref('');
// Who must sign in, when it can only be one person.
const only = ref('');

const WHY: Partial<Record<typeof signIn.view, Why>> = { in: 'sign-in', up: 'sign-in', again: 'again', prove: 'prove', delete: 'delete' };
const why = computed<Why>(() => WHY[signIn.view] ?? 'sign-in');
const hasForm = computed(() => ['in', 'up', 'again', 'prove'].includes(signIn.view) || (signIn.view === 'delete' && !deleting.proved));
const isNew = computed(() => signIn.view === 'up');
const hasEmailForm = computed(() => Boolean(signIn.ways && (isNew.value ? signIn.ways.signUp : signIn.ways.email)));
const hasOther = computed(() => Boolean(signIn.ways?.google || signIn.ways?.openId));

const title = computed(() => {
  switch (signIn.view) {
    case 'up': return t('signIn.create');
    case 'check': return t('check.title');
    case 'forgot': case 'new-password': return t('newPassword.title');
    case 'wait': return t('signIn.wait');
    case 'old-link': return t('link.oldTitle');
    case 'opening': return t('opening.title');
    case 'not-kept': return t(opening.guest ? 'opening.notKept' : 'opening.notOpen');
    case 'again': return t('again.title');
    case 'prove': return t('prove.title');
    case 'computer': return t(computer.step === 'connected' ? 'computer.connected' : computer.step === 'refused' ? 'computer.refused' : computer.step === 'over' ? 'computer.over' : 'computer.title');
    case 'delete': return t('delete.title');
    case 'deleted': return t('delete.done');
    default: return t('signIn.title');
  }
});
const problem = computed(() => signIn.problem && t(signIn.problem.key, signIn.problem.vars));
const startedAt = computed(() => computer.startedAt ? formatDate(computer.startedAt, { dateStyle: 'medium', timeStyle: 'short' }) : '');

const back = computed<(() => void) | null>(() => {
  switch (signIn.view) {
    case 'in': return closeSignIn;
    case 'up': case 'forgot': case 'check': return () => show(only.value ? 'again' : 'in');
    case 'prove': return () => void showComputer(next().cli ?? '');
    case 'delete': return () => show('');
    default: return null;
  }
});

function submit(): void {
  if (isNew.value) void submitSignUp(email.value.trim(), password.value);
  else void submitSignIn(only.value || email.value.trim(), password.value, why.value, why.value === 'prove' ? approveComputer : why.value === 'delete' ? afterDeleteProof : undefined);
}
// The card about an old link, or a problem of someone who is signed in.
function goOn(): void {
  if (canSignIn && !only.value) show('in');
  else reopen();
}

// The first field, or the title where a keyboard on the screen would cover the card.
async function focus(): Promise<void> {
  await nextTick();
  const field = matchMedia('(pointer: fine)').matches ? root.value?.querySelector<HTMLElement>('input:not([readonly])') : null;
  (field ?? root.value?.querySelector<HTMLElement>('h2'))?.focus();
}
function reset(): void {
  password.value = '';
  only.value = readSession()?.user.email ?? '';
  if (signIn.email) email.value = signIn.email;
}
watch(() => signIn.view, () => { reset(); void focus(); });
watch([() => signIn.ways, () => computer.step, () => deleting.proved], () => void focus());
onMounted(() => { reset(); void focus(); });

const paragraph = 'mt-1.5 text-xs text-slate-600 dark:text-neutral-300 leading-relaxed break-words';
const label = 'block text-xs font-medium text-slate-700 dark:text-neutral-200';
const field = 'mt-1 w-full !text-base sm:!text-sm';
const linkButton = 'rounded font-medium text-indigo-600 dark:text-indigo-300 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';
</script>

<template>
  <div ref="root" @keydown.esc="back?.()">
    <h2 id="start-page-title" tabindex="-1" class="mt-4 text-base font-semibold break-words outline-none">{{ title }}</h2>
    <p v-if="signIn.note" id="sign-in-note" role="status" class="mt-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">{{ t(signIn.note) }}</p>

    <template v-if="signIn.view === 'in'">
      <p v-if="next().cli" :class="paragraph">{{ t('computer.signIn') }}</p>
      <p v-if="isGuest" :class="paragraph">{{ t('signIn.keepsGoals') }}</p>
    </template>
    <p v-else-if="signIn.view === 'up' && isGuest" :class="paragraph">{{ t('signIn.keepsGoals') }}</p>
    <p v-else-if="signIn.view === 'again'" :class="paragraph">{{ t('again.body') }}</p>
    <p v-else-if="signIn.view === 'prove'" :class="paragraph">{{ t('prove.body', { email: only }) }}</p>

    <template v-else-if="signIn.view === 'check'">
      <p :class="paragraph">{{ t(signIn.check === 'forgot' ? 'check.forgot' : signIn.check === 'unconfirmed' ? 'check.unconfirmed' : 'check.signUp', { email: signIn.email }) }}</p>
      <p :class="paragraph">{{ t('check.spam') }}</p>
      <p v-if="signIn.sentAgain" role="status" class="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">{{ t('check.sent') }}</p>
      <div class="mt-4 flex flex-wrap gap-2">
        <Button id="check-again" type="button" size="small" severity="secondary" :label="t('check.again')" :loading="signIn.busy" @click="sendAgain()" />
        <Button id="check-sign-in" type="button" size="small" :label="t('signIn.title')" @click="back?.()" />
      </div>
    </template>

    <form v-else-if="signIn.view === 'forgot'" class="mt-3 space-y-3" @submit.prevent="submitForgot(only || email.trim())">
      <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">{{ t('newPassword.intro') }}</p>
      <label :class="label">{{ t('signIn.email') }}<InputText v-if="only" :model-value="only" type="email" name="email" autocomplete="email" dir="ltr" readonly :class="field" /><InputText v-else v-model="email" type="email" name="email" autocomplete="email" dir="ltr" required maxlength="254" :class="field" /></label>
      <Button type="submit" class="w-full" :label="t('newPassword.send')" :loading="signIn.busy" />
    </form>

    <form v-else-if="signIn.view === 'new-password'" class="mt-3 space-y-3" @submit.prevent="submitNewPassword(password)">
      <label :class="label">{{ t('newPassword.label') }}<InputText v-model="password" type="password" name="password" autocomplete="new-password" dir="ltr" required minlength="8" maxlength="128" aria-describedby="password-rule" :class="field" /></label>
      <p id="password-rule" class="!mt-1 text-[11px] text-slate-500 dark:text-neutral-400">{{ t('signIn.passwordRule') }}</p>
      <Button type="submit" class="w-full" :label="t('newPassword.save')" :loading="signIn.busy" />
    </form>

    <template v-else-if="signIn.view === 'wait'">
      <Button v-if="signIn.problem" type="button" size="small" class="mt-4" :label="t('signIn.tryAgain')" @click="confirmAgain()" />
    </template>

    <template v-else-if="signIn.view === 'old-link'">
      <p :class="paragraph">{{ t('link.old') }}</p>
      <Button id="link-go-on" type="button" size="small" class="mt-4" :label="t(canSignIn || only ? 'signIn.title' : 'signIn.openGoaal')" @click="goOn()" />
    </template>

    <Button v-else-if="signIn.view === 'done'" id="sign-in-open" type="button" size="small" class="mt-4" :label="t('signIn.openGoaal')" @click="reopen()" />

    <p v-else-if="signIn.view === 'opening' && opening.guest" :class="paragraph">{{ t('opening.keeping') }}</p>

    <template v-else-if="signIn.view === 'not-kept'">
      <p id="not-kept-reason" role="alert" :class="paragraph">{{ t(opening.reason === 'full' ? 'opening.full' : opening.reason === 'gone' ? 'opening.gone' : opening.reason === 'offline' ? 'problem.offline' : 'problem.failed') }}</p>
      <p v-if="opening.guest && opening.reason !== 'gone'" :class="paragraph">{{ t('opening.safe') }}</p>
      <div class="mt-4 flex flex-wrap gap-2">
        <Button v-if="opening.reason !== 'gone'" id="keep-again" type="button" size="small" :label="t('signIn.tryAgain')" @click="openAccount()" />
        <Button v-if="opening.reason === 'gone'" id="keep-copy" type="button" size="small" severity="secondary" :label="t('guest.downloadCopy')" @click="exportWorkspaceFile()" />
        <Button v-if="opening.guest && (opening.reason === 'full' || opening.reason === 'gone')" id="keep-without" type="button" size="small" :severity="opening.reason === 'full' ? 'secondary' : undefined" :label="t('opening.without')" @click="openWithoutGuest()" />
        <Button v-if="!person" id="keep-stay" type="button" size="small" severity="secondary" text :label="t(opening.guest ? 'opening.stay' : 'signOut.action')" @click="leave()" />
      </div>
    </template>

    <template v-else-if="signIn.view === 'computer'">
      <template v-if="computer.step === 'connected'">
        <p :class="paragraph">{{ t('computer.connectedBody') }}</p>
        <Button id="computer-close" type="button" size="small" severity="secondary" class="mt-4" :label="t('signIn.openGoaal')" @click="show('')" />
      </template>
      <template v-else-if="computer.step === 'over' || computer.step === 'refused'">
        <p v-if="computer.step === 'over'" :class="paragraph">{{ t('computer.overBody') }}</p>
        <Button id="computer-close" type="button" size="small" severity="secondary" class="mt-4" :label="t('signIn.openGoaal')" @click="show('')" />
      </template>
      <template v-else-if="computer.step === 'ask'">
        <p :class="paragraph">{{ t('computer.asks', { email: person?.email ?? '' }) }}</p>
        <dl id="computer-asks" class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-slate-100 dark:bg-neutral-900 px-3 py-2 text-xs">
          <!-- The command shows the same one, and asks to compare them. -->
          <dt class="text-slate-500 dark:text-neutral-400">{{ t('computer.code') }}</dt><dd id="computer-code" dir="ltr" class="font-mono font-semibold rtl:text-right">{{ next().cli }}</dd>
          <dt class="text-slate-500 dark:text-neutral-400">{{ t('computer.name') }}</dt><dd class="min-w-0 break-words font-medium">{{ computer.label }}</dd>
          <dt class="text-slate-500 dark:text-neutral-400">{{ t('computer.place') }}</dt><dd class="min-w-0 break-words font-medium">{{ computer.place || t('computer.unknown') }}</dd>
          <dt class="text-slate-500 dark:text-neutral-400">{{ t('computer.time') }}</dt><dd class="font-medium">{{ startedAt }}</dd>
        </dl>
        <p class="mt-3 text-xs font-medium text-slate-900 dark:text-neutral-100 leading-relaxed">{{ t('computer.warning') }}</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <Button id="computer-approve" type="button" size="small" :label="t('computer.approve')" :loading="signIn.busy" @click="allowComputer()" />
          <Button id="computer-refuse" type="button" size="small" severity="secondary" :label="t('computer.refuse')" :disabled="signIn.busy" @click="refuseComputer()" />
        </div>
      </template>
      <Button v-else-if="signIn.problem" type="button" size="small" class="mt-4" :label="t('signIn.tryAgain')" @click="lookUp()" />
      <p v-else role="status" :class="paragraph">{{ t('signIn.wait') }}</p>
    </template>

    <template v-else-if="signIn.view === 'delete'">
      <p id="delete-warning" :class="paragraph">{{ t('delete.body') }}</p>
      <button type="button" :class="[linkButton, 'mt-2 text-xs']" @click="exportWorkspaceFile()">{{ t('guest.downloadCopy') }}</button>
      <p v-if="!deleting.proved" class="mt-3 text-xs font-medium text-slate-900 dark:text-neutral-100">{{ t('delete.proof') }}</p>
      <Button v-else id="delete-now" type="button" class="mt-4 w-full" severity="danger" :label="t('delete.now')" :loading="signIn.busy" @click="deleteAccount()" />
    </template>

    <template v-else-if="signIn.view === 'deleted'">
      <p :class="paragraph">{{ t(account.goalsDeleted ? 'delete.doneBody' : 'delete.doneLater') }}</p>
      <Button id="deleted-close" type="button" size="small" severity="secondary" class="mt-4" :label="t('signIn.openGoaal')" @click="reopen()" />
    </template>

    <p v-if="problem" id="sign-in-problem" role="alert" class="mt-2 text-xs text-red-600 dark:text-red-400 leading-relaxed break-words">{{ problem }}</p>

    <template v-if="hasForm">
      <template v-if="signIn.ways">
        <div v-if="hasOther" class="mt-4 space-y-2">
          <Button v-if="signIn.ways.openId && !isNew" id="sign-in-openid" type="button" class="w-full" :severity="hasEmailForm ? 'secondary' : undefined" :label="t('signIn.openId')" :disabled="signIn.busy" @click="goOpenId(why)" />
          <Button v-if="signIn.ways.google" id="sign-in-google" type="button" class="w-full" severity="secondary" :label="t('signIn.google')" :disabled="signIn.busy" @click="goGoogle(why)" />
        </div>
        <p v-if="hasOther && hasEmailForm" class="mt-3 text-center text-[11px] text-slate-500 dark:text-neutral-400">{{ t('signIn.or') }}</p>
        <form v-if="hasEmailForm" id="sign-in-form" class="mt-3 space-y-3" @submit.prevent="submit()">
          <label :class="label">{{ t('signIn.email') }}<InputText v-if="only" :model-value="only" type="email" name="email" autocomplete="email" dir="ltr" readonly :class="field" /><InputText v-else v-model="email" type="email" name="email" autocomplete="email" dir="ltr" required maxlength="254" :class="field" /></label>
          <label :class="label">{{ t('signIn.password') }}<InputText v-if="isNew" v-model="password" type="password" name="password" autocomplete="new-password" dir="ltr" required minlength="8" maxlength="128" aria-describedby="password-rule" :class="field" /><InputText v-else v-model="password" type="password" name="password" autocomplete="current-password" dir="ltr" required maxlength="128" :class="field" /></label>
          <p v-if="isNew" id="password-rule" class="!mt-1 text-[11px] text-slate-500 dark:text-neutral-400">{{ t('signIn.passwordRule') }}</p>
          <Button id="sign-in-submit" type="submit" class="w-full" :label="t(isNew ? 'signIn.create' : signIn.view === 'delete' || signIn.view === 'prove' ? 'signIn.goOn' : 'signIn.title')" :loading="signIn.busy" />
        </form>
        <p v-if="hasEmailForm && !isNew && (signIn.view === 'in' || signIn.view === 'again')" class="mt-3 text-xs">
          <button id="sign-in-forgot" type="button" :class="linkButton" @click="show('forgot')">{{ t('signIn.forgot') }}</button>
        </p>
        <p v-if="signIn.view === 'in' && signIn.ways.signUp" class="mt-3 text-xs text-slate-600 dark:text-neutral-300">{{ t('signIn.noAccount') }} <button id="sign-in-create" type="button" :class="linkButton" @click="show('up')">{{ t('signIn.create') }}</button></p>
        <p v-if="isNew" class="mt-3 text-xs text-slate-600 dark:text-neutral-300">{{ t('signIn.haveAccount') }} <button type="button" :class="linkButton" @click="show('in')">{{ t('signIn.title') }}</button></p>
      </template>
      <Button v-else-if="signIn.problem" type="button" size="small" class="mt-4" :label="t('signIn.tryAgain')" @click="signIn.problem = null; loadWays()" />
      <p v-else role="status" :class="paragraph">{{ t('signIn.wait') }}</p>
    </template>

    <div v-if="signIn.view === 'again'" class="mt-4 border-t border-slate-200 dark:border-neutral-700 pt-3 text-xs">
      <template v-if="account.unsaved">
        <p role="alert" class="text-slate-600 dark:text-neutral-300 leading-relaxed">{{ t('signOut.unsaved') }}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="small" severity="secondary" :label="t('guest.downloadCopy')" @click="exportWorkspaceFile()" />
          <Button id="sign-out-anyway" type="button" size="small" severity="danger" text :label="t('signOut.anyway')" :loading="account.working" @click="signOut({ anyway: true })" />
        </div>
      </template>
      <template v-else>{{ t('again.other') }} <button id="sign-out" type="button" :class="linkButton" :disabled="account.working" @click="signOut()">{{ t('signOut.action') }}</button></template>
    </div>

    <p v-if="back && signIn.view !== 'check' && signIn.view !== 'up'" class="mt-4 text-xs"><button id="sign-in-back" type="button" :class="linkButton" @click="back()">{{ t('signIn.back') }}</button></p>
  </div>
</template>
