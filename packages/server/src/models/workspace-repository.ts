import { mkdir, readdir, readFile, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { assignShortIds, isSafeId, needsIds } from '../shared/short-ids.ts';
import { MAX_GOAL_BYTES } from '../shared/attachments.ts';
import { createAttachmentStore } from './attachment-store.ts';
import { acceptSave, goalJson, nextIndex, nodeIds, planSave, snapshot, validWorkspace, versionsBefore, versionTree } from './goal-rules.ts';
import type { Before, CompareAndSwapResult, GoalState, SavedWorkspace, WorkspaceChanges, WorkspaceDelta, WorkspaceSnapshot } from './goal-rules.ts';
import { KEPT_VERSIONS, openVersion } from './goal-versions.ts';
import { errorCode, exists, lockFile, writeAtomic } from './files.ts';
import { createGoalStore } from './goal-store.ts';
import type { StoredGoals } from './goal-store.ts';
import type { Tables } from './sqlite/tables.ts';
import { backupDataFolder, DELETED_FOLDER, GOAL_FILE, GOALS_FOLDER, moveOldFiles, OLD_CHATS_FILE } from './layout-move.ts';
import { fromRoot } from '../node/paths.ts';
import type { GoalNode, Tab, Workspace } from '../shared/types.ts';

export const MAX_BYTES = MAX_GOAL_BYTES;
export const KEPT_BACKUPS = 20;
// Daily copies of the database: goals, chats and history.
export const KEPT_DAYS = 7;
// Goals, chats and earlier versions are in a database (see goal-store.ts). A deleted goal is also
// written to deleted/<goal-id>/goal.json. Its chats and versions stay in the database until someone
// removes that folder.

// Parsed JSON before it is checked: any property may hold anything.
type Untrusted = { [key: string]: unknown } | null | undefined;

// What read() returns. `workspace` is null before anything has been saved.
interface WorkspaceState extends GoalState {
  // The revision in the database, which the next save replaces.
  stored: number;
  legacy?: boolean;
  // Goals still in the JSON files of Goaal 1.4 or older.
  old?: StoredGoals;
  // Goals with a task whose ID is not saved yet, and the goals as they were read, as JSON.
  withoutIds?: string[];
  original?: string;
}

interface LocalBefore extends Before {
  stored: number;
  legacy: boolean;
}

// Source checkouts keep their existing workspace; installed packages use a stable user folder.
export const DEFAULT_DATA_DIRECTORY = existsSync(fromRoot('packages', 'app', 'index.html'))
  ? fromRoot('data')
  : join(homedir(), '.goaal');

export type WorkspaceRepository = ReturnType<typeof createWorkspaceRepository>;

export function createWorkspaceRepository(directory: string = process.env.GOAAL_DATA_DIR || DEFAULT_DATA_DIRECTORY) {
  const dataDirectory = resolve(directory);
  const goalsDirectory = join(dataDirectory, GOALS_FOLDER);
  const store = createGoalStore(dataDirectory, goalsDirectory);
  const { file } = store;
  const deletedDirectory = join(dataDirectory, DELETED_FOLDER);
  const attachments = createAttachmentStore(dataDirectory);
  const invalid = () => new Error(`Invalid workspace: ${file}. Restore a valid backup from the backups folder before saving.`);

  async function readState(): Promise<WorkspaceState> {
    const saved = await store.read();
    const { revision, stored, index } = saved;
    if (saved.from === 'none') return { revision: 0, workspace: null, index: null, stored };
    const workspace: Workspace = { tabs: saved.tabs };
    if (!validWorkspace(workspace)) throw invalid();
    if (saved.from === 'single') {
      assignShortIds(workspace);
      return { revision, workspace: { tabs: workspace.tabs.map(({ id, tree }) => ({ id, tree })) }, index: null, stored, legacy: true };
    }
    if (saved.from === 'json') return { revision, workspace, index, stored, old: saved };
    const withoutIds = workspace.tabs.filter(tab => needsIds(tab.tree)).map(tab => tab.id);
    const original = withoutIds.length ? JSON.stringify({ revision, workspace }, null, 2) + '\n' : undefined;
    assignShortIds(workspace);
    return { revision, workspace, index, stored, withoutIds, original };
  }

  // One startup check for goals shared before 1.4.0. Only keep tab IDs,
  // never share keys. This also works before the first online sync.
  let existingShares: Promise<Set<string>> | undefined;
  async function sharedTabs(): Promise<Set<string>> {
    try {
      const state = JSON.parse(await readFile(join(dataDirectory, 'shares.json'), 'utf8'));
      if (Array.isArray(state?.shares)) return new Set(state.shares.map((entry: Untrusted) => entry?.tabId).filter(isSafeId));
    } catch (error) {
      // Damaged share settings must not block access to the local workspace.
      if (errorCode(error) !== 'ENOENT') console.error('Could not read shared goal IDs.');
    }
    return new Set();
  }

  // Goals whose IDs could not be saved, such as one with no room left. The next start tries again.
  const skipIds = new Set<string>();
  async function goalsToNumber(state: WorkspaceState): Promise<string[]> {
    const active = await (existingShares ??= sharedTabs());
    return state.workspace?.tabs.filter(tab => !skipIds.has(tab.id) &&
      (state.withoutIds?.includes(tab.id) || (!tab.tree.sharedIds && active.has(tab.id)))).map(tab => tab.id) ?? [];
  }

  // Saves the IDs that goals were given while reading, so that later changes can't alter them.
  // Needs the workspace lock.
  async function saveIds(state: WorkspaceState, ids: string[]): Promise<WorkspaceState> {
    const active = await existingShares!;
    if (state.original) await saveBackup(state.revision, state.original);
    const attempt = async (from: WorkspaceState, chosen: string[]): Promise<void> => {
      const before = localSnapshot(from);
      for (const tab of from.workspace!.tabs) if (chosen.includes(tab.id) && active.has(tab.id)) tab.tree.sharedIds = true;
      await write({ revision: from.revision + 1, workspace: from.workspace! }, before, false, new Set(chosen));
    };
    try { await attempt(state, ids); }
    catch {
      // One goal that can't be saved must not lock people out of all of them.
      for (const id of ids) {
        try { await attempt(await readState(), [id]); }
        catch (error) {
          skipIds.add(id);
          console.error(`Could not save the task IDs of a goal: ${(error as Error).message}`);
        }
      }
    }
    return readState();
  }

  async function current(): Promise<WorkspaceState> {
    for (let attempt = 0; ; attempt++) {
      try {
        let state = await readState();
        if (state.old || (await goalsToNumber(state)).length) state = await locked(async current => current);
        return state;
      } catch (error) {
        // A goal deleted or moved between reading the index and its file: read both again.
        if (attempt >= 3 || !(error as Error).message.startsWith('Missing goal file')) throw error;
        await delay(50);
      }
    }
  }

  async function read(): Promise<WorkspaceSnapshot> {
    const { revision, workspace } = await current();
    return { revision, workspace };
  }

  async function readSince(since: number): Promise<WorkspaceDelta | null> {
    const { revision, workspace, index, withoutIds } = await current();
    // Goals whose task IDs could not be saved can look different each time.
    if (!workspace || !index || withoutIds?.length || since < 1 || since > revision) return null;
    const changed = new Set(index.goals.filter(goal => goal.changed > since).map(goal => goal.id));
    return { revision, since, order: workspace.tabs.map(tab => tab.id), changed: workspace.tabs.filter(tab => changed.has(tab.id)) };
  }

  // Moves chats and versions of Goaal 1.4 or older into the database. Needs the workspace lock. Returns the
  // goals whose chats could not be read.
  async function moveFiles(state: WorkspaceState, backup: () => Promise<string>): Promise<Map<string, Error>> {
    const tables = store.tables();
    const broken = await moveOldFiles({ dataDirectory, saved: new Set(state.workspace?.tabs.map(tab => tab.id)), tables, backup });
    if (!broken.size) tables.setFilesMoved();
    return broken;
  }

  // The folders in deleted/. Only a missing folder counts as empty: one that can't be read must not
  // look like one that someone cleared.
  const deletedNames = (): Promise<string[]> =>
    readdir(deletedDirectory).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; });

  // Keeps deleted/ in step with the goals. One that came back (from a backup, or a shared goal
  // joined again) leaves it. One whose folder someone removed is forgotten, with its chats.
  async function tidyDeleted(workspace: Workspace, tables: Tables): Promise<void> {
    const saved = new Set(workspace.tabs.map(tab => tab.id));
    const names = await deletedNames();
    for (const id of names.filter(name => saved.has(name))) {
      await rm(join(deletedDirectory, id, GOAL_FILE), { force: true });
      await rmdir(join(deletedDirectory, id)).catch(() => {});
    }
    if (!tables.filesMoved()) return;
    for (const goalId of tables.deletedGoalIds()) if (!names.includes(goalId)) tables.forgetGoal(goalId);
  }

  // Goals in deleted/, so their images are kept as long as they are.
  async function deletedGoals(): Promise<Tab[]> {
    const goals = await Promise.all((await deletedNames()).map(async name => {
      try { return JSON.parse(await readFile(join(deletedDirectory, name, GOAL_FILE), 'utf8')) as Tab; }
      catch (error) {
        // Missing or damaged. Any other problem may pass, so its images must stay until then.
        if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR' || error instanceof SyntaxError) return null;
        throw error;
      }
    }));
    return goals.filter((goal): goal is Tab => Boolean(goal?.tree));
  }

  const localSnapshot = (state: WorkspaceState): LocalBefore => ({ ...snapshot(state), stored: state.stored, legacy: Boolean(state.legacy) });

  // Before a write that removes goals or tasks, or that takes over a single-file workspace, save
  // the previous workspace as one file in backups/ (newest 20 kept). Copying a backup over
  // workspace.json restores it.
  // `replaced`: the goals in the database, when a backup was copied back over them.
  async function backup(before: LocalBefore, saved: SavedWorkspace, replaced: Tab[]): Promise<void> {
    if (replaced.length) await saveBackup(before.stored, JSON.stringify({ revision: before.stored, workspace: { tabs: replaced } }, null, 2) + '\n');
    if (!before.ids.size) return;
    const next = nodeIds(saved.workspace);
    if (!before.legacy && [...before.ids].every(id => next.has(id))) return;
    const tabs = before.order.map(id => {
      // Every ID in before.order has its goal text in before.goals.
      const { tree }: { tree: GoalNode } = JSON.parse(before.goals.get(id)!);
      return { id, tree };
    });
    await saveBackup(before.revision, JSON.stringify({ revision: before.revision, workspace: { tabs } }, null, 2) + '\n');
  }

  async function saveBackup(revision: number, json: string): Promise<void> {
    const folder = join(dataDirectory, 'backups');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await writeAtomic(join(folder, `workspace-${stamp}-r${revision}.json`), json);
    const names = (await readdir(folder)).filter(name => /^workspace-.*\.json$/.test(name)).sort();
    await Promise.all(names.slice(0, -KEPT_BACKUPS).map(name => unlink(join(folder, name)).catch(() => {})));
  }

  // Before the first save of each day, copies the whole database to backups/goaal-<date>.db. All goals
  // are in one file, so one damaged file must not be the only copy.
  async function backupToday(): Promise<void> {
    const folder = join(dataDirectory, 'backups');
    const target = join(folder, `goaal-${new Date().toISOString().slice(0, 10)}.db`);
    if (await exists(target)) return;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      store.tables().copyTo(temporary);
      await rename(temporary, target);
    } finally { await rm(temporary, { force: true }); }
    const names = (await readdir(folder)).filter(name => /^goaal-\d{4}-\d\d-\d\d\.db$/.test(name)).sort();
    await Promise.all(names.slice(0, -KEPT_DAYS).map(name => unlink(join(folder, name)).catch(() => {})));
  }

  async function write(saved: SavedWorkspace, before: LocalBefore, archive = true, force = new Set<string>()): Promise<void> {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    await attachments.externalize(saved.workspace);
    const plan = planSave(saved.workspace, before, MAX_BYTES, force);
    const { goals, changed } = plan;
    // Nothing changed. A page from an earlier Goaal sends its own IDs on every check, and
    // must not make a new revision each time.
    if (plan.sameOrder && !changed.length) {
      saved.revision = before.revision;
      return cleanUp(saved.workspace);
    }
    const replaced = before.legacy && before.stored ? await store.readStored() : [];
    await backup(before, saved, replaced);
    // A full disk or a locked folder must not stop the save itself.
    if (before.stored) await backupToday().catch(error => console.error('Could not make the daily backup:', (error as Error).message));

    const kept = new Set(goals.map(({ tab }) => tab.id));
    // Goal -> its text, of those that this save removes.
    const removed = new Map([...replaced.map(tab => [tab.id, goalJson(tab)] as const), ...before.goals].filter(([id]) => !kept.has(id)));
    const index = nextIndex(saved.revision, plan, before, removed.keys());
    const versions = archive ? await versionsBefore(plan, before) : [];
    // First, so that a deleted goal is never without its file. If the save fails, the next one tidies it.
    for (const [id, json] of removed) {
      await mkdir(join(deletedDirectory, id), { recursive: true, mode: 0o700 });
      await writeAtomic(join(deletedDirectory, id, GOAL_FILE), json);
    }
    // The first save on a computer that never had Goaal 1.4 or older: there is nothing to look for.
    const isNew = !before.stored && !before.legacy && !await exists(goalsDirectory) && !await exists(join(dataDirectory, OLD_CHATS_FILE));
    await store.save(before.stored, index, changed.map(({ tab }) => tab), tables => {
      if (isNew) tables.setFilesMoved();
      for (const version of versions) tables.versions.add(version, KEPT_VERSIONS);
    });
    await cleanUp(saved.workspace);
  }

  // Runs with every save, also one that changes nothing: what deleted goals left, then old images.
  // While chats and versions of Goaal 1.4 or older can't all be read, images they may show are kept.
  async function cleanUp(workspace: Workspace): Promise<void> {
    const tables = store.tables();
    await tidyDeleted(workspace, tables).catch(error => console.error('Could not tidy deleted goals:', (error as Error).message));
    if (!tables.filesMoved()) return;
    await attachments.sweep(workspace, deletedGoals, async () => tables.versions.images()).catch(error => console.error('Attachment cleanup failed:', (error as Error).message));
  }

  async function locked<T>(action: (state: WorkspaceState, before: LocalBefore) => Promise<T>): Promise<T> {
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    // Every writer, including Vite, holds the same cross-process lock.
    const release = await lockFile(file);
    try {
      let state = await readState();
      if (state.old) {
        let saved: Promise<string> | undefined;
        const backup = () => saved ??= backupDataFolder(dataDirectory);
        await store.moveJson(state.old, backup);
        // Broken chats must not lock people out of their goals; opening the chats reports it.
        await moveFiles(state, backup).catch(error => console.error((error as Error).message));
        state = await readState();
      }
      const ids = await goalsToNumber(state);
      if (ids.length) state = await saveIds(state, ids);
      return await action(state, localSnapshot(state));
    } finally { await release(); }
  }

  async function prepareVersion(workspace: Workspace, id: string, version: string): Promise<GoalNode | null> {
    const saved = store.tables().versions.read(id, version);
    return versionTree(workspace, id, saved && await openVersion(saved));
  }

  return {
    directory: dataDirectory,
    file,
    deletedDirectory,
    attachments,
    read,
    readSince,
    // Null until something is saved.
    tables: store.existing,
    close: store.close,
    async enableSharedIds(id: string) {
      return locked(async (state, before) => {
        const tab = state.workspace?.tabs.find(tab => tab.id === id);
        if (!state.workspace || !tab || tab.tree.sharedIds) return;
        tab.tree.sharedIds = true;
        await write({ revision: state.revision + 1, workspace: state.workspace }, before, false);
      });
    },
    async goalHistory(id: string, version?: string) {
      return locked(async state => {
        if (!state.workspace?.tabs.some(tab => tab.id === id)) return null;
        if (!version) return { versions: store.tables().versions.list(id) };
        const tree = await prepareVersion(state.workspace, id, version);
        return tree ? { version, revision: state.revision, tree } : null;
      });
    },
    async restoreGoal(id: string, version: string, revision: number): Promise<SavedWorkspace | null> {
      return locked(async (current, before) => {
        const workspace = current.workspace;
        if (!workspace || current.revision !== revision) return null;
        const goal = workspace.tabs.find(tab => tab.id === id);
        if (!goal) return null;
        const tree = await prepareVersion(workspace, id, version);
        if (!tree) return null;
        goal.tree = tree;
        const saved = { workspace, revision: revision + 1 };
        await write(saved, before);
        return saved;
      });
    },
    // Called before every chat operation. Does nothing once everything of Goaal 1.4 or older has moved.
    // Returns the goals whose chats could not be read.
    async moveOldData(): Promise<Map<string, Error>> {
      if (await store.isOld()) await read();
      const none = new Map<string, Error>();
      const tables = store.existing();
      // Without a database: chats of Goaal 1.0, or a backup copied over workspace.json just before the update.
      const waiting = async () => await exists(join(dataDirectory, OLD_CHATS_FILE)) || (await exists(store.file) && await exists(goalsDirectory));
      if (tables ? tables.filesMoved() : !await waiting()) return none;
      let saved: Promise<string> | undefined;
      return locked(async state => await moveFiles(state, () => saved ??= backupDataFolder(dataDirectory, [GOALS_FOLDER, DELETED_FOLDER, OLD_CHATS_FILE])));
    },
    async compareAndSwap(revision: number, workspace: Workspace, changes?: WorkspaceChanges | null): Promise<CompareAndSwapResult> {
      return locked(async (current, before): Promise<CompareAndSwapResult> => {
        const next = acceptSave(current, revision, workspace, changes);
        if (!next) return { conflict: true, saved: { revision: current.revision, workspace: current.workspace } };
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
