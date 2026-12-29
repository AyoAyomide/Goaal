import { apiFetch, inCloud, mayKeepCopy, pollEvery, storageKey } from './local-api.ts';
import { isTimeout } from './app/connection-problem.ts';
import { mergeWorkspace } from '../../server/src/shared/merge.ts';
import { settleSavedIds } from '../../server/src/shared/short-ids.ts';
import type { GoalPreview, Workspace } from '../../server/src/shared/types.ts';

export const SYNC_KEY = storageKey('goal_organogram_file_sync_v1');
const SAVED = inCloud ? 'Saved' : 'Saved to file';
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Which goals differ from the last saved copy, and whether goals were reordered, so the
// server can accept a save from an older revision when nobody else touched those goals.
export function goalChanges(base: Workspace | null | undefined, local: Workspace | null | undefined): { goals: string[]; order: boolean } {
  const before = new Map((base?.tabs || []).map(tab => [tab.id, tab]));
  const after = new Map((local?.tabs || []).map(tab => [tab.id, tab]));
  const goals = [...new Set([...before.keys(), ...after.keys()])].filter(id => !equal(before.get(id), after.get(id)));
  const kept = (id: string) => before.has(id) && after.has(id);
  const order = !equal((base?.tabs || []).map(tab => tab.id).filter(kept), (local?.tabs || []).map(tab => tab.id).filter(kept));
  return { goals, order };
}

export function sharedWorkspace(workspace: Workspace): Workspace {
  // Camera position, selected goal, and calculated progress remain local to each device.
  return JSON.parse(JSON.stringify({ tabs: workspace.tabs.map(({ id, tree }) => ({ id, tree })) },
    (key: string, value: unknown) => key.startsWith('_') ? undefined : value));
}

interface AttachmentLike {
  id: string;
  content?: unknown;
}

const isAttachment = (value: unknown): value is AttachmentLike => {
  const id = (value as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' && id.startsWith('attachment_');
};

function attachmentsById(workspace: unknown): Map<string, AttachmentLike> {
  const found = new Map<string, AttachmentLike>();
  JSON.stringify(workspace ?? null, function (this: unknown, key: string, value: unknown) {
    if (key === 'content' && typeof value === 'string' && isAttachment(this)) found.set(this.id, this);
    return value;
  });
  return found;
}

// localStorage holds about 5 MB, so the cache leaves out attachment bodies the file already
// has. Bodies not yet saved stay cached, so files attached offline survive a reload.
function withoutSavedContent<T>(workspace: T, saved: unknown): T {
  const files = attachmentsById(saved);
  return JSON.parse(JSON.stringify(workspace ?? null, function (this: unknown, key: string, value: unknown) {
    return key === 'content' && isAttachment(this) && files.get(this.id)?.content === value ? undefined : value;
  }));
}

// Puts back bodies that were left out of the cache, keeping the file's key order.
function withSavedContent<T>(workspace: T, saved: unknown): T {
  const files = attachmentsById(saved);
  return JSON.parse(JSON.stringify(workspace), (key: string, value: unknown) =>
    isAttachment(value) && typeof value.content !== 'string' && files.has(value.id) ? { ...files.get(value.id), ...value } : value);
}

// What localStorage holds between visits: the last saved copy (base), the local copy,
// and the file revision they came from.
export interface SyncCache {
  base?: Workspace | null;
  local?: Workspace;
  revision?: number;
  baseIsLocal?: boolean;
}

export type SyncState = 'saved' | 'pending' | 'offline' | 'error';

export interface WorkspaceSyncOptions {
  getWorkspace: () => Workspace;
  applyWorkspace: (workspace: Workspace, restored?: boolean) => void;
  onStatus: (message: string, state: SyncState) => void;
  isEditing: () => boolean;
  hasLocalData?: unknown;
}

export interface WorkspaceSync {
  changed(): void;
  start(): Promise<void>;
  flush(): Promise<void>;
  restoreGoal(id: string, preview: GoalPreview): Promise<void>;
}

interface WorkspaceResponse {
  revision: number;
  workspace?: Workspace | null;
}

// Every goal ID in order, and the goals that changed after revision `since`.
interface WorkspaceDelta {
  revision: number;
  since: number;
  order: string[];
  changed: Workspace['tabs'];
}

// What the server had at some revision, exactly as it sent it.
interface ServerCopy {
  revision: number;
  workspace: Workspace;
}

// The server's goals now, from what it had before and what changed since. Null: these two do not fit
// together, so ask for everything.
export function applyDelta(known: ServerCopy, { revision, since, order, changed }: WorkspaceDelta): ServerCopy | null {
  if (since !== known.revision || !Array.isArray(order) || !Array.isArray(changed)) return null;
  const goals = new Map([...known.workspace.tabs, ...changed].map(tab => [tab.id, tab]));
  const tabs = order.map(id => goals.get(id));
  if (!tabs.length || !tabs.every(tab => tab !== undefined)) return null;
  return { revision, workspace: { tabs } };
}

export function readSyncCache(): SyncCache | null {
  try {
    // JSON.parse(null) and JSON.parse('null') both give null.
    const cached: SyncCache | null = JSON.parse(localStorage.getItem(SYNC_KEY) ?? 'null');
    // When the cache matches the file, base is stored once, as local.
    return cached && { ...cached, base: cached.baseIsLocal ? cached.local : cached.base || null };
  }
  catch { return null; }
}

export function createWorkspaceSync({ getWorkspace, applyWorkspace, onStatus, isEditing, hasLocalData }: WorkspaceSyncOptions): WorkspaceSync {
  const cached = readSyncCache();
  let base: Workspace | null | undefined = cached?.base || null;
  let revision = cached?.revision || 0;
  let migrateLocal = Boolean(cached || hasLocalData);
  let running: Promise<void> | undefined;
  let restoring = false;
  // Whether the last request got no full answer, and whether the last sync failed.
  let lost = false;
  let failed = false;
  // Why the server online refused the last save, when the person can do something about it.
  let refused = '';
  // What the last read gave. Never the cache, which leaves out attachment bodies, or `base`, which is this
  // page's own copy after a save. Nothing may change these goals in place.
  let known: ServerCopy | undefined;
  // The last save, when the server kept something else than was sent.
  let answered: { sent: Workspace; kept: Workspace } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function persist() {
    try {
      const local = getWorkspace();
      const value = JSON.stringify(equal(local, base)
        ? { revision, baseIsLocal: true, local: withoutSavedContent(local, base) }
        : { base: withoutSavedContent(base, base), revision, local: withoutSavedContent(local, base) });
      if (mayKeepCopy() && localStorage.getItem(SYNC_KEY) !== value) localStorage.setItem(SYNC_KEY, value);
    } catch {
      onStatus('Browser storage full — keep this tab open', 'error');
    }
  }

  async function request(options: RequestInit = {}, query = ''): Promise<{ data: WorkspaceResponse | WorkspaceDelta; conflict: boolean }> {
    lost = true;
    const response = await apiFetch(`/api/workspace${query}`, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...options });
    lost = false;
    refused = '';
    if (inCloud && [403, 413, 422].includes(response.status)) refused = (await response.json().catch(() => ({})) as { error?: string }).error ?? '';
    if (!response.ok && response.status !== 409) throw new Error(`Storage returned ${response.status}`);
    const data: WorkspaceResponse & Partial<WorkspaceDelta> = await response.json().catch(error => { lost = !(error instanceof SyntaxError); throw error; });
    if (!Number.isSafeInteger(data.revision) || (data.workspace && !Array.isArray(data.workspace.tabs))) {
      throw new Error('Invalid storage response');
    }
    return { data, conflict: response.status === 409 };
  }

  // Asks only for what changed, once this page has everything. An older Goaal always sends everything.
  async function read(): Promise<WorkspaceResponse> {
    let { data } = await request({}, known && `?since=${known.revision}`);
    if ('since' in data) {
      const next = known && applyDelta(known, data);
      if (next) return known = next;
      ({ data } = await request());
    }
    known = 'workspace' in data && data.workspace ? { revision: data.revision, workspace: data.workspace } : undefined;
    return data;
  }

  async function save(body: object): Promise<{ data: WorkspaceResponse; conflict: boolean }> {
    return request({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  function sync(): Promise<void> {
    if (restoring || isEditing()) return Promise.resolve();
    return running ??= syncOnce().finally(() => { running = undefined; });
  }

  async function syncOnce() {
    try {
      const remote = await read();
      // A first-time visitor adopts the server file. Existing browser goals migrate once.
      const current = getWorkspace();
      // An older Goaal on this computer writes task IDs its own way. Sending the same again
      // would never end, so leave it once it has answered.
      if (answered && equal(current, answered.sent) && equal(remote.workspace, answered.kept)) {
        onStatus(SAVED, 'saved');
        return;
      }
      let merged = remote.workspace
        ? (!migrateLocal && !base ? remote.workspace : mergeWorkspace(base, current, remote.workspace))
        : current;
      // If concurrent deletions remove every goal, keep one valid goal.
      if (!merged.tabs.length) merged = { tabs: [remote.workspace?.tabs[0] || current.tabs[0]] };
      if (remote.workspace) merged = withSavedContent(merged, remote.workspace);
      if (remote.workspace && base && !equal(current, base)) settleSavedIds(merged, remote.workspace, current);
      if (isEditing()) return;
      base = remote.workspace;
      revision = remote.revision;
      migrateLocal = true;
      if (!equal(current, merged)) applyWorkspace(merged);
      persist();

      const snapshot = getWorkspace();
      if (!equal(snapshot, base)) {
        // While saving keeps failing, the message about it stays.
        if (!failed) onStatus('Saving…', 'pending');
        const result = await save({ revision, workspace: snapshot, changes: goalChanges(base, snapshot) });
        if (result.conflict) {
          schedule();
          return;
        }
        // The server may have kept newer goals from others; the next poll merges them in.
        base = snapshot;
        revision = result.data.revision;
        persist();
        const kept = result.data.workspace;
        answered = kept && !equal(kept, snapshot) ? { sent: snapshot, kept } : undefined;
        if (answered) schedule();
      }
      failed = false;
      if (equal(getWorkspace(), base)) onStatus(SAVED, 'saved');
      else schedule();
    } catch (error) {
      migrateLocal = true;
      persist();
      failed = true;
      // Goaal may come back with other goals, such as from a backup.
      known = undefined;
      if (!navigator.onLine) onStatus('Offline — saved on this device', 'offline');
      else if (lost || isTimeout(error)) onStatus(inCloud ? 'Not saved online yet — saved on this device' : 'File save pending — saved on this device', 'offline');
      else if (inCloud) onStatus(`${refused || 'Goaal could not save your goals.'} Your changes are kept in this browser.`, 'error');
      else onStatus('Goaal could not save to your goals file. Your changes are kept in this browser. Trying again…', 'error');
      console.warn('Workspace sync pending:', (error as Error).message);
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(sync, 350);
  }

  return {
    async flush() {
      await sync();
      if (!equal(getWorkspace(), base)) await sync();
      if (!equal(getWorkspace(), base)) throw new Error('Wait for your changes to save, then try again.');
    },
    async restoreGoal(id, preview) {
      const stale = 'Your goals changed. Refresh the preview before restoring.';
      if (running) await running;
      const current = getWorkspace();
      if (restoring || isEditing() || !base || !equal(current, base) || revision !== preview.revision) throw new Error(stale);
      if (!current.tabs.some(tab => tab.id === id)) throw new Error(stale);
      restoring = true;
      try {
        // The server swaps just this goal, under the same lock as other writers.
        const result = await save({ revision, restore: { goalId: id, version: preview.version } });
        if (result.conflict || !result.data.workspace) throw new Error(stale);
        base = result.data.workspace;
        revision = result.data.revision;
        applyWorkspace(mergeWorkspace(current, getWorkspace(), base), true);
        persist();
        if (!equal(getWorkspace(), base)) schedule();
      } finally {
        restoring = false;
      }
    },
    changed() {
      migrateLocal = true;
      persist();
      if (!equal(getWorkspace(), base)) {
        onStatus('Saving…', 'pending');
        schedule();
      }
    },
    async start() {
      await sync();
      setInterval(() => {
        // A page in the background still saves, but does not ask for news.
        if (!inCloud || !document.hidden || !equal(getWorkspace(), base)) void sync();
      }, pollEvery(2000));
      window.addEventListener('online', sync);
      window.addEventListener('focus', sync);
      window.addEventListener('storage', event => {
        if (event.key !== SYNC_KEY || !event.newValue) return;
        // Share queued changes with other open tabs even when the server is offline.
        try {
          const other = readSyncCache();
          if (other?.local && !isEditing()) {
            const merged = mergeWorkspace(other.base, getWorkspace(), other.local);
            if (merged.tabs.length && !equal(merged, getWorkspace())) {
              applyWorkspace(merged);
              persist();
            }
          }
        } catch { /* A later server poll can recover from an invalid cache entry. */ }
        schedule();
      });
    },
  };
}
