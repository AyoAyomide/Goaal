import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { adoptIds, assignShortIds, isSafeId, keepLastNumber, lastNumberOf, needsIds } from '../../app/src/short-ids.ts';
import { MAX_NOTES_LENGTH } from '../../app/src/task-notes.ts';
import { validAttachments, MAX_GOAL_BYTES } from '../../app/src/attachments.ts';
import { validPeople } from '../../app/src/task-people.ts';
import { validReview } from '../../app/src/task-state.ts';
import { createAttachmentStore } from './attachment-store.ts';
import { archiveGoal, readVersion, versionImages, versionList } from './goal-history.ts';
import { linksToInternalIds, linksToShortIds } from '../../app/src/task-links.ts';
import { errorCode, exists, lockFile, lockGoalChats, moveFolder, writeAtomic } from './files.ts';
import { backupDataFolder, moveOldChats, OLD_CHATS_FILE } from './layout-move.ts';
import { fromRoot } from './paths.ts';
import type { GoalNode, Tab, Workspace } from '../../app/src/types.ts';

export const MAX_BYTES = MAX_GOAL_BYTES;
export const KEPT_BACKUPS = 20;
// workspace.json is a small index; each goal has a folder, goals/<goal-id>/, that holds goal.json
// and, once it has chats, task-status.json and messages.jsonl (see chat-files.ts). A deleted
// goal's folder moves to deleted/ and stays there until someone removes it.
export const INDEX_FORMAT = 'goaal-workspace-index';
export const GOAL_FORMAT = 'goaal-goal';
export const GOALS_FOLDER = 'goals';
export const DELETED_FOLDER = 'deleted';
export const GOAL_FILE = 'goal.json';
// 1: goals/<goal-id>.json (Goaal 1.0). 2: one folder per goal.
export const LAYOUT_VERSION = 2;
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
  // Goals with a task whose ID is not saved yet, and the goals as they were read, as JSON.
  withoutIds?: string[];
  original?: string;
}

// The state before a change, as text (see snapshot()).
interface Before {
  revision: number;
  index: WorkspaceIndex | null;
  legacy: boolean;
  ids: Set<string>;
  shared: Set<string>;
  // Goal -> the highest task number it gave out.
  lastNumbers: Map<string, number>;
  order: string[];
  goals: Map<string, string>;
}

const isRevisionNumber = (value: unknown): value is number => Number.isSafeInteger(value);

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
    if (!validPeople(node) || !validReview(node)) return false;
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
  const deletedDirectory = join(dataDirectory, DELETED_FOLDER);
  const attachments = createAttachmentStore(dataDirectory);
  const goalFile = (id: string): string => {
    if (!isSafeId(id)) throw new Error(`Invalid goal ID in ${file}.`);
    return join(goalsDirectory, id, GOAL_FILE);
  };
  const oldGoalFile = (id: string): string => join(goalsDirectory, `${id}.json`);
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
    if (typeof saved.version === 'number' && saved.version > LAYOUT_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
    if (!validIndex(saved)) throw invalid();
    const pathOf = saved.version === LAYOUT_VERSION ? goalFile : oldGoalFile;
    const tabs = await Promise.all(saved.goals.map(async ({ id }) => {
      const path = pathOf(id);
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
    const withoutIds = tabs.filter(tab => needsIds(tab.tree)).map(tab => tab.id);
    const original = withoutIds.length ? JSON.stringify({ revision: saved.revision, workspace }, null, 2) + '\n' : undefined;
    assignShortIds(workspace);
    return { revision: saved.revision, workspace, index: saved, withoutIds, original };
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
      const before = snapshot(from);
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

  async function read(): Promise<WorkspaceSnapshot> {
    for (let attempt = 0; ; attempt++) {
      try {
        let state = await readState();
        if (isOldLayout(state) || (await goalsToNumber(state)).length) state = await locked(async current => current);
        return { revision: state.revision, workspace: state.workspace };
      } catch (error) {
        // A goal deleted or moved between reading the index and its file: read both again.
        if (attempt >= 3 || !(error as Error).message.startsWith('Missing goal file')) throw error;
        await delay(50);
      }
    }
  }

  const isOldLayout = (state: WorkspaceState): boolean => Boolean(state.index && state.index.version < LAYOUT_VERSION);

  // Moves goals saved by Goaal 1.0 into folders. Needs the workspace lock.
  async function moveOldGoals(state: WorkspaceState, backup: () => Promise<string>): Promise<WorkspaceState> {
    await backup();
    // isOldLayout checked that the index, and so the workspace, is there.
    for (const tab of state.workspace!.tabs) {
      await mkdir(join(goalsDirectory, tab.id), { recursive: true, mode: 0o700 });
      await writeAtomic(goalFile(tab.id), goalJson(tab));
    }
    const index = { ...state.index!, version: LAYOUT_VERSION };
    await writeAtomic(file, JSON.stringify(index, null, 2) + '\n');
    await tidyGoalFolders(state.workspace!);
    return { ...state, index };
  }

  // Moves the old chats.json into the goal folders. Needs the workspace lock.
  const moveChats = (state: WorkspaceState, backup: () => Promise<string>): Promise<void> => {
    const saved = new Set(state.workspace?.tabs.map(tab => tab.id));
    return moveOldChats({ dataDirectory, folder: id => {
      if (!isSafeId(id)) throw new Error(`Invalid goal ID in ${join(dataDirectory, OLD_CHATS_FILE)}.`);
      return join(saved.has(id) ? goalsDirectory : deletedDirectory, id);
    } }, backup);
  };

  // Leaves one folder per saved goal in goals/: removes 1.0 goal files that were moved, and
  // moves the folders of deleted goals to deleted/. Needs the workspace lock.
  async function tidyGoalFolders(workspace: Workspace): Promise<void> {
    const keep = new Set(workspace.tabs.map(tab => tab.id));
    const entries = await readdir(goalsDirectory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.json')) await unlink(join(goalsDirectory, entry.name)).catch(() => {});
      if (!entry.isDirectory() || keep.has(entry.name) || !isSafeId(entry.name)) continue;
      const release = await lockGoalChats(dataDirectory, entry.name);
      try {
        await mkdir(deletedDirectory, { recursive: true, mode: 0o700 });
        const target = join(deletedDirectory, entry.name);
        await moveFolder(join(goalsDirectory, entry.name), await exists(target) ? `${target}-${Date.now()}` : target);
      } catch (error) {
        // The goal is already out of the index; the next save tries again.
        console.error(`Could not move a deleted goal to ${deletedDirectory}: ${(error as Error).message}`);
      } finally { await release(); }
    }
  }

  // A goal that comes back (from a backup, or a shared goal joined again) gets its chats back.
  async function makeGoalFolder(id: string): Promise<void> {
    const folder = join(goalsDirectory, id);
    if (await exists(folder)) return;
    const deleted = join(deletedDirectory, id);
    if (await exists(deleted)) {
      const release = await lockGoalChats(dataDirectory, id);
      try { return await moveFolder(deleted, folder); }
      finally { await release(); }
    }
    await mkdir(folder, { recursive: true, mode: 0o700 });
  }

  // Goals in deleted/, so their images are kept as long as they are.
  async function deletedGoals(): Promise<Tab[]> {
    const names = await readdir(deletedDirectory).catch(() => []);
    const goals = await Promise.all(names.map(async name => {
      try { return JSON.parse(await readFile(join(deletedDirectory, name, GOAL_FILE), 'utf8')) as Tab; }
      catch { return null; }
    }));
    return goals.filter((goal): goal is Tab => Boolean(goal?.tree));
  }

  const goalJson = (tab: Tab): string => JSON.stringify({ format: GOAL_FORMAT, id: tab.id, tree: tab.tree }, null, 2) + '\n';

  async function historicalImages(): Promise<Set<string>> {
    const images = new Set<string>();
    for (const folder of [goalsDirectory, deletedDirectory]) {
      const entries = await readdir(folder, { withFileTypes: true }).catch(error => {
        if (errorCode(error) === 'ENOENT') return [];
        throw error;
      });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        for (const hash of await versionImages(join(folder, entry.name))) images.add(hash);
      }
    }
    return images;
  }

  // The goal without what is only a view of it: which branches are folded.
  const content = (json: string): string => JSON.stringify(JSON.parse(json), (key, value) => key === 'collapsed' ? undefined : value);

  // What was on disk before a change, kept as text so in-place edits cannot alter it.
  function snapshot(state: WorkspaceState): Before {
    const tabs = state.workspace?.tabs || [];
    return {
      revision: state.revision, index: state.index, legacy: Boolean(state.legacy),
      shared: new Set(tabs.filter(tab => tab.tree.sharedIds).map(tab => tab.id)),
      lastNumbers: new Map(tabs.map(tab => [tab.id, lastNumberOf(tab.tree)])),
      ids: nodeIds(state.workspace), order: tabs.map(tab => tab.id),
      goals: new Map(tabs.map(tab => [tab.id, goalJson(tab)])),
    };
  }

  // Before a write that removes goals or tasks, or that first splits a single-file workspace,
  // save the previous workspace as one file in backups/ (newest 20 kept). Copying a backup
  // over workspace.json restores it.
  async function backup(before: Before, saved: SavedWorkspace): Promise<void> {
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

  async function write(saved: SavedWorkspace, before: Before, archive = true, force = new Set<string>()): Promise<void> {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    await attachments.externalize(saved.workspace);
    for (const { id, tree } of saved.workspace.tabs) {
      // A stale browser save or undo must not make a shared goal private, or lose its IDs.
      if (before.shared.has(id)) tree.sharedIds = true;
      const old = before.goals.get(id);
      if (old && !tree.code) adoptIds(tree, (JSON.parse(old) as Tab).tree);
      keepLastNumber(tree, before.lastNumbers.get(id) ?? 0);
    }
    assignShortIds(saved.workspace);
    const goals = saved.workspace.tabs.map(tab => ({ tab, json: goalJson(tab) }));
    // Older pages can list the same fields in another order.
    const isSame = (id: string, json: string): boolean => {
      const old = before.goals.get(id);
      return !force.has(id) && old !== undefined && (old === json || isDeepStrictEqual(JSON.parse(old), JSON.parse(json)));
    };
    const changed = goals.filter(({ tab, json }) => !before.index || !isSame(tab.id, json));
    for (const { tab, json } of changed) {
      if (Buffer.byteLength(json) > MAX_BYTES) throw new Error(`Goal "${tab.tree.title.slice(0, 80)}" exceeds 5 MB. Remove an attachment or split the goal.`);
    }
    const sameOrder = before.index && JSON.stringify(goals.map(({ tab }) => tab.id)) === JSON.stringify(before.order);
    // Nothing changed. A page from an earlier Goaal sends its own IDs on every check, and
    // must not make a new revision each time.
    if (sameOrder && !changed.length) {
      saved.revision = before.revision;
      return cleanUp(saved.workspace);
    }
    await backup(before, saved);

    const revision = saved.revision;
    const meta = new Map((before.index?.goals || []).map(goal => [goal.id, goal]));
    const order = goals.map(({ tab }) => tab.id);
    const changedIds = new Set(changed.map(({ tab }) => tab.id));
    const deleted: Record<string, number> = { ...(before.index?.deleted || {}) };
    for (const id of before.order) if (!order.includes(id)) deleted[id] = revision;
    for (const id of order) delete deleted[id];
    const recentDeletions = Object.entries(deleted).sort((a, b) => b[1] - a[1]).slice(0, KEPT_DELETIONS);
    const index = {
      format: INDEX_FORMAT,
      version: LAYOUT_VERSION,
      revision,
      orderChanged: sameOrder ? before.index!.orderChanged : revision,
      goals: goals.map(({ tab }) => {
        const previous = meta.get(tab.id);
        const isChanged = !previous || changedIds.has(tab.id);
        return { id: tab.id, changed: isChanged ? revision : previous.changed, created: previous ? previous.created : revision };
      }),
      deleted: Object.fromEntries(recentDeletions),
    };

    // Goal files first, then the index that points at them, then folders no goal uses.
    // A crash part-way leaves every goal file complete and the index still readable.
    await mkdir(goalsDirectory, { recursive: true, mode: 0o700 });
    for (const { tab } of changed) await makeGoalFolder(tab.id);
    for (const { tab, json } of changed) {
      const previous = before.goals.get(tab.id);
      // A single-file legacy workspace is backed up as a whole before its first split.
      if (!archive || !before.index || !previous || content(previous) === content(json)) continue;
      // History is an extra: a problem there must not stop the goal from being saved.
      await archiveGoal(goalFile(tab.id), previous).catch(error => console.error(`Could not add to the history of "${tab.tree.title.slice(0, 80)}":`, (error as Error).message));
    }
    await Promise.all(changed.map(({ tab, json }) => writeAtomic(goalFile(tab.id), json)));
    await writeAtomic(file, JSON.stringify(index, null, 2) + '\n');
    await cleanUp(saved.workspace);
  }

  // Runs with every save, also one that changes nothing: folders no goal uses, then old images.
  async function cleanUp(workspace: Workspace): Promise<void> {
    await tidyGoalFolders(workspace);
    await attachments.sweep(workspace, deletedGoals, historicalImages).catch(error => console.error('Attachment cleanup failed:', (error as Error).message));
  }

  async function locked<T>(action: (state: WorkspaceState, before: Before) => Promise<T>): Promise<T> {
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    // Every writer, including Vite, holds the same cross-process lock.
    const release = await lockFile(file);
    try {
      let state = await readState();
      if (isOldLayout(state)) {
        let saved: Promise<string> | undefined;
        const backup = () => saved ??= backupDataFolder(dataDirectory);
        state = await moveOldGoals(state, backup);
        // Broken chats must not lock people out of their goals; opening the chats reports it.
        await moveChats(state, backup).catch(error => console.error((error as Error).message));
      }
      const ids = await goalsToNumber(state);
      if (ids.length) state = await saveIds(state, ids);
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

  async function prepareVersion(workspace: Workspace, id: string, version: string): Promise<GoalNode | null> {
    const archived = await readVersion(join(goalsDirectory, id), version);
    if (!archived || archived.id !== id) return null;
    const other = workspace.tabs.filter(tab => tab.id !== id);
    const restored = { tabs: [...other, archived] };
    if (!validWorkspace(restored)) throw new Error('This version conflicts with the current workspace.');
    // Its tasks get the IDs they have now. A task that was deleted since gets its own back,
    // unless another has it. Links follow the tasks they were written for.
    const original = structuredClone(archived);
    const current = workspace.tabs.find(tab => tab.id === id)?.tree;
    if (current) adoptIds(archived.tree, current);
    if (current?.sharedIds) archived.tree.sharedIds = true;
    if (assignShortIds(restored)) {
      linksToInternalIds(archived.tree, { tabs: [original] });
      linksToShortIds(archived.tree, restored);
    }
    return archived.tree;
  }

  return {
    directory: dataDirectory,
    file,
    goalsDirectory,
    deletedDirectory,
    attachments,
    read,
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
        const folder = join(goalsDirectory, id);
        if (!version) return { versions: await versionList(folder) };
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
    // Called before every chat operation, so no move is left to start while a goal's chat lock
    // is held (the workspace lock must come first). Does nothing once everything has moved.
    async moveOldData(): Promise<void> {
      const index = await readFile(file, 'utf8').then(text => JSON.parse(text) as Untrusted, () => null);
      if (index?.format === INDEX_FORMAT && typeof index.version === 'number' && index.version < LAYOUT_VERSION) await read();
      if (!await exists(join(dataDirectory, OLD_CHATS_FILE))) return;
      await locked(state => moveChats(state, () => backupDataFolder(dataDirectory)));
    },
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
