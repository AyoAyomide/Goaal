import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import lockfile from 'proper-lockfile';
import { assignShortIds, isSafeId } from '../../app/src/short-ids.ts';
import { MAX_NOTES_LENGTH } from '../../app/src/task-notes.ts';
import { validAttachments, MAX_GOAL_BYTES } from '../../app/src/attachments.ts';
import { createAttachmentStore } from './attachment-store.ts';
import { fromRoot } from './paths.ts';
import type { GoalNode, Tab, Workspace } from '../../app/src/types.ts';

export const MAX_BYTES = MAX_GOAL_BYTES;
export const KEPT_BACKUPS = 20;
// workspace.json is a small index; each goal lives in goals/<goal-id>.json.
export const INDEX_FORMAT = 'goaal-workspace-index';
export const GOAL_FORMAT = 'goaal-goal';
export const GOALS_FOLDER = 'goals';
const KEPT_DELETIONS = 1000;

// Parsed JSON before it is checked: any property may hold anything.
type Untrusted = { [key: string]: unknown } | null | undefined;

// One entry per goal in workspace.json: the revisions that last changed and created it.
export interface GoalMeta {
  id: string;
  changed: number;
  created: number;
}

// workspace.json: the order of goals plus the revisions used to merge concurrent saves.
export interface WorkspaceIndex {
  format: typeof INDEX_FORMAT;
  version: number;
  revision: number;
  orderChanged: number;
  goals: GoalMeta[];
  // Deleted goal ID -> the revision that deleted it.
  deleted: Record<string, number>;
}

// What read() returns. `workspace` is null before anything has been saved.
export interface WorkspaceSnapshot {
  revision: number;
  workspace: Workspace | null;
}

export interface SavedWorkspace {
  revision: number;
  workspace: Workspace;
}

// Optional hint sent with a save from an older revision: the goal IDs it changed and
// whether it reordered goals. Checked before use.
export interface WorkspaceChanges {
  goals?: unknown;
  order?: unknown;
}

export type CompareAndSwapResult =
  | { conflict: true; saved: WorkspaceSnapshot }
  | { conflict: false; saved: SavedWorkspace };

interface WorkspaceState extends WorkspaceSnapshot {
  index: WorkspaceIndex | null;
  legacy?: boolean;
}

// The state before a change, as text (see snapshot()).
interface Before {
  revision: number;
  index: WorkspaceIndex | null;
  legacy: boolean;
  ids: Set<string>;
  order: string[];
  goals: Map<string, string>;
}

const isRevisionNumber = (value: unknown): value is number => Number.isSafeInteger(value);
const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

function nodeIds(workspace: Workspace | null | undefined): Set<string> {
  const ids = new Set<string>();
  const walk = (node: GoalNode | undefined): void => { if (node?.id) ids.add(node.id); (node?.children || []).forEach(walk); };
  (workspace?.tabs || []).forEach(tab => walk(tab.tree));
  return ids;
}
// Source checkouts keep their existing workspace; installed packages use a stable user folder.
export const DEFAULT_DATA_DIRECTORY = existsSync(fromRoot('app', 'index.html'))
  ? fromRoot('data')
  : join(homedir(), '.goaal');

export function validWorkspace(value: unknown): value is Workspace {
  const workspace = value as Untrusted;
  if (!workspace || !Array.isArray(workspace.tabs) || !workspace.tabs.length || workspace.tabs.length > 500) return false;
  const ids = new Set<unknown>();
  let count = 0;
  function nodeValid(node: Untrusted, depth = 0): boolean {
    if (!node || depth > 100 || ++count > 20000 || !isSafeId(node.id) ||
      typeof node.title !== 'string' || node.title.length > 10000 || ids.has(node.id) ||
      (node.notes !== undefined && (typeof node.notes !== 'string' || node.notes.length > MAX_NOTES_LENGTH))) return false;
    if (node.attachments !== undefined && !validAttachments(node.attachments)) return false;
    ids.add(node.id);
    return node.children === undefined || (Array.isArray(node.children) && node.children.every((child: Untrusted) => nodeValid(child, depth + 1)));
  }
  return workspace.tabs.every((tab: Untrusted) => {
    if (!tab || !isSafeId(tab.id) || ids.has(tab.id)) return false;
    ids.add(tab.id);
    return nodeValid(tab.tree as Untrusted);
  });
}

export type WorkspaceRepository = ReturnType<typeof createWorkspaceRepository>;

export function createWorkspaceRepository(directory: string = process.env.GOAAL_DATA_DIR || DEFAULT_DATA_DIRECTORY) {
  const dataDirectory = resolve(directory);
  const file = join(dataDirectory, 'workspace.json');
  const goalsDirectory = join(dataDirectory, GOALS_FOLDER);
  const attachments = createAttachmentStore(dataDirectory);
  const goalFile = (id: string): string => {
    if (!isSafeId(id)) throw new Error(`Invalid goal ID in ${file}.`);
    return join(goalsDirectory, `${id}.json`);
  };
  const invalid = () => new Error(`Invalid workspace file: ${file}. Restore a valid backup from the backups folder before saving.`);

  function validIndex(index: { [key: string]: unknown }): index is { [key: string]: unknown } & WorkspaceIndex {
    const revisionOk = (value: unknown): boolean => isRevisionNumber(value) && value >= 0;
    return Boolean(revisionOk(index.revision) && revisionOk(index.orderChanged) && Array.isArray(index.goals) && index.goals.length <= 500 &&
      index.goals.every((goal: Untrusted) => goal && isSafeId(goal.id) && revisionOk(goal.changed) && revisionOk(goal.created)) &&
      index.deleted && typeof index.deleted === 'object' && Object.values(index.deleted).every(revisionOk));
  }

  // Returns the saved workspace plus the index that describes it. A workspace.json that
  // holds the whole workspace (Goaal 1.0, or a backup copied back) is read as it is and
  // split into goal files on the next save.
  async function readState(): Promise<WorkspaceState> {
    let saved: Untrusted;
    try { saved = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (errorCode(error) === 'ENOENT') return { revision: 0, workspace: null, index: null };
      if (error instanceof SyntaxError) throw invalid();
      throw error;
    }
    if (saved?.format !== INDEX_FORMAT) {
      if (!isRevisionNumber(saved?.revision) || saved.revision < 0 || !validWorkspace(saved.workspace)) throw invalid();
      assignShortIds(saved.workspace);
      return { revision: saved.revision, workspace: { tabs: saved.workspace.tabs.map(({ id, tree }) => ({ id, tree })) }, index: null, legacy: true };
    }
    if (!validIndex(saved)) throw invalid();
    const tabs = await Promise.all(saved.goals.map(async ({ id }) => {
      const path = goalFile(id);
      let goal: Untrusted;
      try { goal = JSON.parse(await readFile(path, 'utf8')); }
      catch (error) {
        if (errorCode(error) === 'ENOENT') throw new Error(`Missing goal file: ${path}. Restore a backup from the backups folder before saving.`);
        if (error instanceof SyntaxError) throw new Error(`Invalid goal file: ${path}. Restore a backup from the backups folder before saving.`);
        throw error;
      }
      if (goal?.format !== GOAL_FORMAT || goal.id !== id) throw new Error(`Invalid goal file: ${path}. Restore a backup from the backups folder before saving.`);
      // Checked by validWorkspace below.
      return { id, tree: goal.tree as GoalNode };
    }));
    const workspace = { tabs };
    if (!validWorkspace(workspace)) throw invalid();
    assignShortIds(workspace);
    return { revision: saved.revision, workspace, index: saved };
  }

  async function read(): Promise<WorkspaceSnapshot> {
    const { revision, workspace } = await readState();
    return { revision, workspace };
  }

  const goalJson = (tab: Tab): string => JSON.stringify({ format: GOAL_FORMAT, id: tab.id, tree: tab.tree }, null, 2) + '\n';

  // What was on disk before a change, kept as text so in-place edits cannot alter it.
  function snapshot(state: WorkspaceState): Before {
    const tabs = state.workspace?.tabs || [];
    return {
      revision: state.revision, index: state.index, legacy: Boolean(state.legacy),
      ids: nodeIds(state.workspace), order: tabs.map(tab => tab.id),
      goals: new Map(tabs.map(tab => [tab.id, goalJson(tab)])),
    };
  }

  async function writeAtomic(path: string, text: string): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  // Before a write that removes goals or tasks, or that first splits a single-file workspace,
  // save the previous workspace as one file in backups/ (newest 20 kept). Copying a backup
  // over workspace.json restores it.
  async function backup(before: Before, saved: SavedWorkspace): Promise<void> {
    if (!before.ids.size) return;
    const next = nodeIds(saved.workspace);
    if (!before.legacy && [...before.ids].every(id => next.has(id))) return;
    const folder = join(dataDirectory, 'backups');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const tabs = before.order.map(id => {
      // Every ID in before.order has its goal text in before.goals.
      const { tree }: { tree: GoalNode } = JSON.parse(before.goals.get(id)!);
      return { id, tree };
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await writeAtomic(join(folder, `workspace-${stamp}-r${before.revision}.json`),
      JSON.stringify({ revision: before.revision, workspace: { tabs } }, null, 2) + '\n');
    const names = (await readdir(folder)).filter(name => /^workspace-.*\.json$/.test(name)).sort();
    await Promise.all(names.slice(0, -KEPT_BACKUPS).map(name => unlink(join(folder, name)).catch(() => {})));
  }

  async function write(saved: SavedWorkspace, before: Before): Promise<void> {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    await attachments.externalize(saved.workspace);
    assignShortIds(saved.workspace);
    const goals = saved.workspace.tabs.map(tab => ({ tab, json: goalJson(tab) }));
    for (const { tab, json } of goals) {
      if (Buffer.byteLength(json) > MAX_BYTES) throw new Error(`Goal "${tab.tree.title.slice(0, 80)}" exceeds 5 MB. Remove an attachment or split the goal.`);
    }
    await backup(before, saved);

    const revision = saved.revision;
    const meta = new Map((before.index?.goals || []).map(goal => [goal.id, goal]));
    const order = goals.map(({ tab }) => tab.id);
    const changed = goals.filter(({ tab, json }) => !before.index || before.goals.get(tab.id) !== json);
    const deleted: Record<string, number> = { ...(before.index?.deleted || {}) };
    for (const id of before.order) if (!order.includes(id)) deleted[id] = revision;
    for (const id of order) delete deleted[id];
    const recentDeletions = Object.entries(deleted).sort((a, b) => b[1] - a[1]).slice(0, KEPT_DELETIONS);
    const sameOrder = before.index && JSON.stringify(order) === JSON.stringify(before.order);
    const index = {
      format: INDEX_FORMAT,
      version: 1,
      revision,
      orderChanged: sameOrder ? before.index!.orderChanged : revision,
      goals: goals.map(({ tab, json }) => {
        const previous = meta.get(tab.id);
        const isChanged = !previous || before.goals.get(tab.id) !== json;
        return { id: tab.id, changed: isChanged ? revision : previous.changed, created: previous ? previous.created : revision };
      }),
      deleted: Object.fromEntries(recentDeletions),
    };

    // Goal files first, then the index that points at them, then files no goal uses.
    // A crash part-way leaves every goal file complete and the index still readable.
    await mkdir(goalsDirectory, { recursive: true, mode: 0o700 });
    await Promise.all(changed.map(({ tab, json }) => writeAtomic(goalFile(tab.id), json)));
    await writeAtomic(file, JSON.stringify(index, null, 2) + '\n');
    const keep = new Set(order.map(id => `${id}.json`));
    const names = await readdir(goalsDirectory).catch(() => []);
    await Promise.all(names.filter(name => name.endsWith('.json') && !keep.has(name))
      .map(name => unlink(join(goalsDirectory, name)).catch(() => {})));
    await attachments.sweep(saved.workspace).catch(error => console.error('Attachment cleanup failed:', (error as Error).message));
  }

  async function locked<T>(action: (state: WorkspaceState, before: Before) => Promise<T>): Promise<T> {
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    // Every writer, including Vite, holds the same cross-process lock.
    const release = await lockfile.lock(file, {
      realpath: false,
      stale: 10000,
      update: 5000,
      retries: { retries: 40, minTimeout: 25, maxTimeout: 250, randomize: true },
    });
    try {
      const state = await readState();
      return await action(state, snapshot(state));
    } finally { await release(); }
  }

  // A browser that saved from an older revision still succeeds when nobody else changed the
  // goals it changed: `changes` lists those goal IDs and whether it reordered goals.
  // Called only when state.index and state.workspace are set.
  function mergeByGoal(state: WorkspaceState, revision: number, workspace: Workspace, changes: { goals: string[]; order: boolean }): Workspace | null {
    const index = state.index!;
    const current = state.workspace!;
    const meta = new Map(index.goals.map(goal => [goal.id, goal]));
    const deletedAt = index.deleted;
    const mine = new Map(workspace.tabs.map(tab => [tab.id, tab]));
    const theirs = new Map(current.tabs.map(tab => [tab.id, tab]));
    const touched = new Set(changes.goals);
    for (const id of touched) {
      // Every saved goal has an entry in the index.
      if (theirs.has(id) ? meta.get(id)!.changed > revision : (deletedAt[id] ?? -1) > revision) return null;
    }
    if (changes.order && index.orderChanged > revision) return null;
    const extra = current.tabs.filter(tab => !mine.has(tab.id) && !touched.has(tab.id)).map(tab => tab.id);
    const order = changes.order
      ? [...workspace.tabs.map(tab => tab.id), ...extra]
      : [...current.tabs.map(tab => tab.id), ...workspace.tabs.filter(tab => !theirs.has(tab.id) && touched.has(tab.id)).map(tab => tab.id)];
    const tabs = [...new Set(order)].map(id => touched.has(id) ? mine.get(id) : theirs.get(id)).filter((tab): tab is Tab => Boolean(tab));
    const merged: Workspace = { tabs };
    return validWorkspace(merged) ? merged : null;
  }

  return {
    directory: dataDirectory,
    file,
    goalsDirectory,
    attachments,
    read,
    async compareAndSwap(revision: number, workspace: Workspace, changes?: WorkspaceChanges | null): Promise<CompareAndSwapResult> {
      return locked(async (current, before): Promise<CompareAndSwapResult> => {
        let next: Workspace | null = workspace;
        if (revision !== current.revision) {
          const usable = changes && current.index && current.workspace && revision < current.revision &&
            Array.isArray(changes.goals) && changes.goals.length <= 1000 && changes.goals.every(isSafeId);
          next = usable ? mergeByGoal(current, revision, workspace, { goals: changes.goals as string[], order: Boolean(changes.order) }) : null;
          if (!next) return { conflict: true, saved: { revision: current.revision, workspace: current.workspace } };
        }
        const saved: SavedWorkspace = { revision: current.revision + 1, workspace: next };
        await write(saved, before);
        return { conflict: false, saved };
      });
    },
    // Runs `mutator` on the saved workspace (an empty one if none) and saves the result.
    async update<T>(mutator: (workspace: Workspace) => T | Promise<T>): Promise<T> {
      return locked(async (current, before) => {
        const workspace: Workspace = current.workspace || { tabs: [] };
        const result = await mutator(workspace);
        await write({ revision: current.revision + 1, workspace }, before);
        return result;
      });
    },
  };
}
