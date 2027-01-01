// The copies of goals that this browser keeps for someone who signed in, one for each workspace. The page only shows and
// saves the open one. This file takes care of the others: changes that wait in them go to the workspace where they were
// made, and never to another one. After that the copy goes.
import { reactive } from 'vue';
import { ACCESS_HEADER, apiFetch, person, PLACE_HEADER, refusalCode, workspaceCopies } from '../local-api.ts';
import { createWorkspaceSync, goalChanges, readSyncCache, sharedWorkspace, SYNC_NAME } from '../workspace-sync.ts';
import type { SyncCache } from '../workspace-sync.ts';
import { isSampleGoal } from '../../../server/src/shared/templates.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';
import { keepRefused } from './refused.ts';
import type { RefusedReason } from './refused.ts';
import { copiesOf } from './session.ts';

const IMAGES = 'goaal-images';
const lockName = (id: string): string => `goaal.open.${workspaceCopies(person!.id, id)}`;
const syncKey = (id: string): string => workspaceCopies(person!.id, id) + SYNC_NAME;

// Workspaces with changes that the server does not have yet, other than the open one.
export const waiting = reactive({ ids: [] as string[] });

const isSaved = (text: string): boolean => {
  try { return (JSON.parse(text) as { baseIsLocal?: boolean }).baseIsLocal === true; } catch { return false; }
};

function otherCopies(): { id: string; saved: boolean }[] {
  const start = copiesOf(person!.id);
  const end = `.${SYNC_NAME}`;
  return Object.keys(localStorage)
    .filter(key => key.startsWith(start) && key.endsWith(end))
    .map(key => ({ id: key.slice(start.length, -end.length), saved: isSaved(localStorage.getItem(key) ?? '') }))
    .filter(({ id }) => id !== person!.workspace);
}

// Every page tells the others which workspace it has open, so that none of them touches its copy.
export function holdOpenCopy(): void {
  if (person) void navigator.locks?.request(lockName(person.workspace), { mode: 'shared' }, () => new Promise(() => {}));
}

// Does something with the copy of a workspace that no page has open.
async function whenClosed(id: string, work: () => Promise<void> | void): Promise<void> {
  await navigator.locks?.request(lockName(id), { ifAvailable: true }, async lock => { if (lock) await work(); });
}

function removeCopy(id: string): void {
  const start = workspaceCopies(person!.id, id);
  for (const key of Object.keys(localStorage)) if (key.startsWith(start)) localStorage.removeItem(key);
}

// Adds unsaved changes to the copy of Drafts at `key`: the difference between `base` and `local`. The next sync saves
// them there. `there`: the goals that Drafts has on the server. A changed goal that is not there comes back as it is here.
export function addChanges(key: string, base: Workspace | null | undefined, local: Workspace, there: Set<string>): void {
  const changed = new Set(goalChanges(base, local).goals);
  const saved = new Set(base?.tabs.map(({ id }) => id));
  // Drafts have no folders.
  const pick = (workspace: Workspace | null | undefined): Workspace['tabs'] => (workspace?.tabs ?? []).filter(({ id }) => changed.has(id)).map(({ id, tree }) => ({ id, tree }));
  const before = readSyncCache(localStorage.getItem(key));
  const others = (tabs: Workspace['tabs'] = []): Workspace['tabs'] => tabs.filter(({ id }) => !changed.has(id));
  const copy: SyncCache = {
    base: { tabs: [...others(before?.base?.tabs), ...pick(base).filter(({ id }) => there.has(id))] },
    revision: before?.revision ?? 0,
    // The sample goal of a visitor that nobody changed is not worth keeping.
    local: { tabs: [...others(before?.local?.tabs), ...pick(local).filter(({ id, tree }) => saved.has(id) || !isSampleGoal(id, tree))] },
  };
  localStorage.setItem(key, JSON.stringify(copy));
}

// Drafts have another ID now. False: this browser has no room, and nothing changed.
export function moveUnsaved(from: string, to: string): boolean {
  const copy = readSyncCache(localStorage.getItem(syncKey(from)));
  if (copy?.local && !copy.baseIsLocal) try { addChanges(syncKey(to), copy.base, copy.local, new Set()); } catch { return false; }
  removeCopy(from);
  return true;
}

// Everything of the open workspace, when this person may not read it anymore.
export async function removeOpenCopy(): Promise<void> {
  if (!person) return;
  removeCopy(person.workspace);
  await globalThis.caches?.delete(IMAGES).catch(() => false);
}

// Saves what waits in one copy, in the same way as the page does for the open workspace.
async function save(id: string): Promise<void> {
  const key = syncKey(id);
  const copy = readSyncCache(localStorage.getItem(key));
  if (!copy?.local) return;
  let goals: Workspace = sharedWorkspace(copy.local);
  let [mayRead, mayWrite, reason] = [true, true, 'no-write' as RefusedReason];
  const sync = createWorkspaceSync({
    key,
    ask: async (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set(PLACE_HEADER, id);
      const response = await apiFetch(path, { ...init, headers });
      const words = response.headers.get(ACCESS_HEADER)?.split(/\s+/);
      if (words) {
        mayRead = words.includes('owner') || words.includes('read');
        mayWrite = words.includes('owner') || words.includes('write');
      }
      const code = await refusalCode(response);
      if (code === 'no-read' || code === 'no-workspace') { mayRead = false; reason = code; }
      if (code === 'no-write') mayWrite = false;
      return response;
    },
    getWorkspace: () => goals,
    applyWorkspace: workspace => { goals = sharedWorkspace(workspace); },
    canRead: () => mayRead,
    canSave: () => mayRead && mayWrite,
    onRefused: unsaved => keepRefused(unsaved, 'no-write', id),
    onDropped: unsaved => keepRefused(unsaved, 'gone-goal', id),
    onStatus: () => {},
    isEditing: () => false,
  });
  try {
    await sync.flush();
    if (mayRead) return;
    const unsaved = sync.forget();
    if (unsaved) keepRefused(unsaved, reason, id);
    removeCopy(id);
  } catch { /* It waits for the next time. */ } finally { sync.stop(); }
}

let running = false;
export async function saveWaiting(): Promise<void> {
  if (!person || running) return;
  running = true;
  try {
    for (const { id, saved } of otherCopies()) await whenClosed(id, async () => {
      if (!saved) await save(id);
      // Where the map was and which folders are closed can stay: there are no goals in that.
      const text = localStorage.getItem(syncKey(id));
      if (text !== null && isSaved(text)) localStorage.removeItem(syncKey(id));
    });
  } finally {
    running = false;
    readWaiting();
  }
}

// What waits in a copy, for a download. Files that are only on the server are not in it.
export function waitingGoals(id: string): Workspace | null {
  const goals = readSyncCache(localStorage.getItem(syncKey(id)))?.local;
  return goals ? sharedWorkspace(goals) : null;
}

// Every workspace with changes that the server does not have yet, also the open one.
export function unsavedCopies(): string[] {
  const start = copiesOf(person!.id);
  const end = `.${SYNC_NAME}`;
  return Object.keys(localStorage).filter(key => key.startsWith(start) && key.endsWith(end) && !isSaved(localStorage.getItem(key) ?? '')).map(key => key.slice(start.length, -end.length));
}

export function readWaiting(): void {
  waiting.ids = person ? otherCopies().filter(({ saved }) => !saved).map(({ id }) => id) : [];
}

// After the first sync of the open workspace.
export function followCopies(): void {
  if (!person) return;
  void saveWaiting();
  addEventListener('online', () => void saveWaiting());
  setInterval(() => { if (waiting.ids.length) void saveWaiting(); }, 60_000);
}
