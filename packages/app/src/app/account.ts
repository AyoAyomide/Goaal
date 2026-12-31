// The account of someone who signed in: their workspaces and connected computers, signing out, and deleting it all.
// AccountDialog.vue shows it, and SignInCard.vue the cards about deleting.
import { reactive, watch } from 'vue';
import { apiFetch, person } from '../local-api.ts';
import { t } from '../i18n/index.ts';
import type { AccountWorkspace } from './open-account.ts';
import { askService, copiesOf, readSession, removeSession, revoke, updateSession } from './session.ts';
import type { Tokens } from './session.ts';
import { busy, FAILED, OFFLINE, reopen, show, signIn } from './sign-in.ts';
import type { Problem } from './sign-in.ts';
import { card } from './start-page.ts';
import { closeDialog, flushGoalChanges, openDialog, requestConfirm, state } from './store.ts';

export interface Computer { id: string; label: string; createdAt: number; lastUsedAt: number }

export const account = reactive({
  workspaces: [] as AccountWorkspace[],
  computers: null as Computer[] | null,
  // Said once after a sign-in: the goals of the guest are in a workspace of their own.
  tellGuest: false,
  // They wait in this browser, because there was no room.
  guestLater: false,
  working: false,
  // Signing out would lose changes.
  unsaved: false,
  problem: null as Problem | null,
  // After a delete: whether the goals are gone from the server already.
  goalsDeleted: true,
});

const HOUR = 60 * 60 * 1000;

export function workspaceName({ id, name }: AccountWorkspace): string {
  const index = account.workspaces.findIndex(workspace => workspace.id === id);
  // The server gives these two names. More than one can have the same.
  const own = name === 'Guest goals' ? t('account.guestGoals') : name === 'Earlier goals' ? t('account.earlierGoals') : name || t('account.main');
  const same = account.workspaces.slice(0, index).filter(workspace => workspace.name === name).length;
  return same ? `${own} ${same + 1}` : own;
}

export async function readAccount(): Promise<void> {
  try {
    const response = await apiFetch('/api/account', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const { workspaces } = await response.json() as { workspaces: AccountWorkspace[] };
    account.workspaces = workspaces;
    // The open one is gone, such as an empty one after a guest signed in on another device.
    if (workspaces.length && !workspaces.some(({ id }) => id === person!.workspace) && await updateSession(person!.id, { workspace: workspaces[0]!.id })) reopen();
  } catch { /* The list from before still shows. */ }
}

export async function readComputers(): Promise<void> {
  account.problem = null;
  try {
    const { ok, data } = await askService<{ grants: Computer[] }>('/v1/cli/grants', { method: 'GET', as: person!.id });
    if (ok) account.computers = data.grants ?? [];
    else account.problem = FAILED;
  } catch { account.problem = OFFLINE; }
}

export async function removeComputer({ id }: Computer): Promise<void> {
  account.problem = null;
  try {
    const { ok, status } = await askService(`/v1/cli/grants/${encodeURIComponent(id)}`, { method: 'DELETE', as: person!.id });
    if (ok || status === 404) account.computers = (account.computers ?? []).filter(computer => computer.id !== id);
    else account.problem = FAILED;
  } catch { account.problem = OFFLINE; }
}

// After the first sync.
export function followAccount(): void {
  if (!person) return;
  // The card is on top of everything, so nothing may wait behind it with the focus.
  watch(() => signIn.view, view => { if (view === 'again') closeDialog(); });
  void readAccount();
  setInterval(() => { if (!document.hidden) void readAccount(); }, HOUR);
  const session = readSession();
  account.guestLater = Boolean(session?.guestLater);
  if (!session?.tellGuest) return;
  // Not on top of a card, such as the request of an app.
  const stop = watch([card, () => state.ui.dialog], ([shown, dialog]) => {
    if (shown || dialog) return;
    queueMicrotask(() => stop());
    account.tellGuest = true;
    openDialog('account');
    void updateSession(person!.id, { tellGuest: false });
  }, { immediate: true });
}

async function saveAll(): Promise<boolean> {
  try { await flushGoalChanges(); return true; } catch { return false; }
}

export async function openWorkspace({ id }: AccountWorkspace): Promise<void> {
  if (account.working) return;
  account.working = true;
  const open = async (): Promise<void> => { if (await updateSession(person!.id, { workspace: id })) reopen(); };
  try {
    if (await saveAll()) await open();
    // The copy keeps the name of its own workspace, so nothing gets in the other one.
    else requestConfirm(t('account.leaveTitle'), t('account.leaveBody'), () => void open(), t('account.open'), false);
  } catch { account.problem = FAILED; } finally { account.working = false; }
}

// Whether this browser has changes of this person that the server did not get, in any workspace.
function hasUnsaved(): boolean {
  return Object.keys(localStorage).some(key => {
    if (!key.startsWith(copiesOf(person!.id)) || !key.endsWith('goal_organogram_file_sync_v1')) return false;
    try { return !(JSON.parse(localStorage.getItem(key)!) as { baseIsLocal?: boolean }).baseIsLocal; } catch { return false; }
  });
}

// Every copy in this browser goes. The page has to open again after this.
async function clear(): Promise<string> {
  const refresh = await removeSession(person!.id);
  await globalThis.caches?.delete('goaal-images').catch(() => false);
  return refresh;
}

export async function signOut({ anyway = false } = {}): Promise<void> {
  if (account.working) return;
  Object.assign(account, { working: true, unsaved: false, problem: null });
  try {
    if (!anyway) {
      await saveAll();
      if (hasUnsaved()) { account.unsaved = true; return; }
    }
    await revoke(await clear());
    reopen();
  } catch { account.problem = FAILED; } finally { account.working = false; }
}

// --- Deleting ---

let firebaseIdToken = '';
// They always show who they are first: whoever finds an open browser must not be able to delete everything.
export const deleting = reactive({ proved: false });

export function askDelete(): void {
  closeDialog();
  firebaseIdToken = '';
  deleting.proved = false;
  show('delete');
}

export async function afterDeleteProof(tokens: Tokens): Promise<void> {
  firebaseIdToken = tokens.firebaseIdToken ?? '';
  deleting.proved = true;
  show('delete');
}

export const deleteAccount = (): Promise<void> => busy(async () => {
  const { ok, status, data } = await askService<{ goalsDeleted: boolean; signInAgain: boolean }>('/v1/account', { method: 'DELETE', body: firebaseIdToken ? { firebaseIdToken } : {}, as: person!.id });
  if (!ok) {
    const isOld = status === 401 || (status === 403 && data.signInAgain === true);
    if (isOld) { deleting.proved = false; firebaseIdToken = ''; }
    signIn.problem = isOld ? { key: 'delete.again' } : FAILED;
    return;
  }
  account.goalsDeleted = data.goalsDeleted !== false;
  show('deleted');
  await clear();
});
