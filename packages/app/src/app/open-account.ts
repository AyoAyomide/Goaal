// The first time that the goals of someone who signed in open in this browser. The goals that they made here as a guest go
// to their account, before anything else is asked of the server. Until that worked, the guest and their token stay.
import { cloudUrl, forgetGuest, guestCopies, guestToken, workspaceCopies } from '../local-api.ts';
import { dropSampleGoal } from '../../../server/src/shared/templates.ts';
import type { SyncCache } from '../workspace-sync.ts';
import { reactive } from 'vue';
import { alone, personFetch, readSession, removeSession, revoke, updateSession } from './session.ts';
import { reopen, show, signIn } from './sign-in.ts';

export interface AccountWorkspace { id: string; name: string; role: string }

export const opening = reactive({
  // Whether there are goals of a guest to keep.
  guest: false,
  // full: the account has too many workspaces. gone: the server does not have the guest's goals anymore.
  reason: '' as '' | 'full' | 'gone' | 'offline' | 'failed',
});

const WAIT = 20_000;
const SYNC_NAME = 'goal_organogram_file_sync_v1';

const ask = (id: string, path: string, init: RequestInit = {}): Promise<Response> =>
  personFetch(id, cloudUrl + path, { cache: 'no-store', signal: AbortSignal.timeout(WAIT), ...init });

function read(key: string): SyncCache | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as SyncCache | null; } catch { return null; }
}

// Under its new name, also when the browser has no room for both at once.
function rename(from: string, to: string): void {
  const value = localStorage.getItem(from);
  if (value === null) return;
  localStorage.removeItem(from);
  try { localStorage.setItem(to, value); } catch (error) {
    localStorage.setItem(from, value);
    throw error;
  }
}

// The guest's copy can have changes that the server did not get yet, so it goes along.
function moveCopies(from: string, to: string): void {
  for (const key of Object.keys(localStorage)) if (key.startsWith(from)) rename(key, to + key.slice(from.length));
}

// Nothing of the guest was ever saved on the server, so there is no workspace of theirs. What is only in this browser is
// added to the first one.
function addUnsaved(from: string, to: string): void {
  const copy = read(from + SYNC_NAME);
  if (!copy?.local?.tabs || copy.baseIsLocal) return;
  dropSampleGoal(copy.local);
  if (!copy.local.tabs.length) return;
  const before = read(to + SYNC_NAME);
  const own = before?.local?.tabs ?? [];
  const tabs = [...own, ...copy.local.tabs.filter(tab => !own.some(({ id }) => id === tab.id))];
  localStorage.setItem(to + SYNC_NAME, JSON.stringify({ base: before ? (before.baseIsLocal ? before.local : before.base) ?? null : null, revision: before?.revision ?? 0, local: { tabs } } satisfies SyncCache));
}

function stop(reason: typeof opening.reason): void {
  opening.reason = reason;
  show('not-kept');
}

async function open(): Promise<void> {
  const session = readSession();
  // Another tab did it, or signed out.
  if (!session || session.ended || (session.workspace && (!guestToken() || session.guestLater))) return reopen();
  const { id } = session.user;
  const token = session.guestLater ? '' : guestToken();
  let isGone = false;

  if (token) {
    // Which workspace the guest has, while their token still works.
    const guest = await fetch(`${cloudUrl}/api/account`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(WAIT) });
    if (guest.ok) {
      const { workspaces } = await guest.json() as { workspaces: AccountWorkspace[] };
      await updateSession(id, { guestWorkspace: workspaces[0]?.id });
    }
    isGone = guest.status === 401;
    // Without knowing their workspace, what was not saved yet would go to the wrong one.
    if (!guest.ok && !isGone) return stop('failed');
    // It is fine to ask twice: the answer to an earlier try can be lost.
    const kept = await ask(id, '/api/guest/keep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    if (!kept.ok) {
      if (readSession()?.ended) return void await leave();
      return stop(kept.status === 413 ? 'full' : kept.status === 401 && isGone ? 'gone' : 'failed');
    }
  }

  const account = await ask(id, '/api/account');
  if (readSession()?.ended) return void await leave();
  const { workspaces = [] } = await account.json().catch(() => ({})) as { workspaces?: AccountWorkspace[] };
  const [first] = [session.workspace, workspaces[0]?.id].filter(found => found && workspaces.some(({ id: one }) => one === found));
  if (!account.ok || !first) return stop('failed');
  const guestWorkspace = readSession()?.guestWorkspace;
  const theirs = workspaces.find(workspace => workspace.id === guestWorkspace)?.id;
  if (token) {
    if (theirs) moveCopies(guestCopies(token), workspaceCopies(id, theirs));
    else addUnsaved(guestCopies(token), workspaceCopies(id, first));
  }
  await updateSession(id, { workspace: first, ...(token ? { tellGuest: Boolean(theirs) && theirs !== first } : {}) });
  if (token) forgetGuest();
  reopen();
}

export async function openAccount(): Promise<void> {
  opening.guest = Boolean(guestToken()) && !readSession()?.guestLater;
  signIn.busy = false;
  show('opening');
  try { await alone('goaal.open', open); } catch { stop('offline'); }
}

// Signs out again. The guest is still here, with everything.
export async function leave(): Promise<void> {
  const session = readSession();
  if (session) await revoke(await removeSession(session.user.id));
  reopen();
}

// Opens the account without the goals of the guest. They wait here until there is room, or are gone already.
export async function openWithoutGuest(): Promise<void> {
  const session = readSession();
  if (opening.reason === 'gone') forgetGuest();
  else if (session) await updateSession(session.user.id, { guestLater: true });
  await openAccount();
}

// Tries again to add the goals that wait.
export async function addGuestGoals(id: string): Promise<void> {
  await updateSession(id, { guestLater: false });
  reopen();
}
