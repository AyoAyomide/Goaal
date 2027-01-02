// What a save of goals must do (see shard-repository.ts). Nothing here reads or writes anything.
import { isDeepStrictEqual } from 'node:util';
import RefusedError from '../errors/refusedError.ts';
import { validAttachments } from '../shared/attachments.ts';
import { keepFolders, validFolders } from '../shared/folders.ts';
import { MAX_LEVELS } from '../shared/move-task.ts';
import { isPlaybookTab, validPlaybook } from '../shared/playbooks.ts';
import { adoptIds, assignShortIds, isSafeId, keepLastNumber, lastNumberOf } from '../shared/short-ids.ts';
import { linksToInternalIds, linksToShortIds } from '../shared/task-links.ts';
import { MAX_NOTES_LENGTH } from '../shared/task-notes.ts';
import { validPeople } from '../shared/task-people.ts';
import { validRules } from '../shared/task-rules.ts';
import { validReview } from '../shared/task-state.ts';
import type { Folder, GoalNode, GoalVersion, Tab, Workspace } from '../shared/types.ts';
import { newVersion } from './goal-versions.ts';
import type { GoalIndex, NewVersion } from './sqlite/goal-tables.ts';
import type { FileStore } from './stored-images.ts';

export const GOAL_FORMAT = 'goaal-goal';
const KEPT_DELETIONS = 1000;

// Parsed JSON before it is checked: any property may hold anything.
type Untrusted = { [key: string]: unknown } | null | undefined;

export interface WorkspaceSnapshot {
  revision: number;
  workspace: Workspace | null;
}

export interface SavedWorkspace {
  revision: number;
  workspace: Workspace;
}

// What changed after revision `since`. `order` names every goal, so one that is missing was deleted. `folders` are all
// folders, where there can be any.
export interface WorkspaceDelta {
  revision: number;
  since: number;
  order: string[];
  changed: Tab[];
  folders?: Folder[];
}

// Optional hint sent with a save from an older revision: the goal IDs it changed and
// whether it reordered goals or changed the list of folders. Checked before use.
export interface WorkspaceChanges {
  goals?: unknown;
  order?: unknown;
  folders?: unknown;
}

export type CompareAndSwapResult =
  | { conflict: true; saved: WorkspaceSnapshot }
  | { conflict: false; saved: SavedWorkspace };

// What the goal tools and the goal routes need from a place that stores goals.
export interface GoalRepository {
  read(): Promise<WorkspaceSnapshot>;
  // Null: read everything. `since` is too old, or not a revision of these goals.
  readSince(since: number): Promise<WorkspaceDelta | null>;
  // Runs `mutator` on the saved workspace (an empty one if none) and saves the result.
  // It can run again, when another process saved first. `history: false`: the goals as they were are not kept.
  // `lostFiles`: files that the goals name, but that nobody has anymore. `also` runs in the same step as the save, after it:
  // when it throws, nothing is saved.
  update<T>(mutator: (workspace: Workspace) => T | Promise<T>, options?: UpdateOptions): Promise<T>;
  // `prepare` changes a copy of what was sent, once it is known what is saved.
  compareAndSwap(revision: number, workspace: Workspace, changes?: WorkspaceChanges | null, prepare?: (sent: Workspace, saved: Workspace | null) => void): Promise<CompareAndSwapResult>;
  goalHistory(id: string, version?: string): Promise<{ versions: GoalVersion[] } | { version: string; revision: number; tree: GoalNode } | null>;
  restoreGoal(id: string, version: string, revision: number, prepare?: (tree: GoalNode, saved: Workspace) => void): Promise<SavedWorkspace | null>;
  attachments: FileStore;
  // false: whoever asks is not the owner, so goals that they leave out come back.
  mayDelete?: boolean;
}

export interface UpdateOptions { history?: boolean; lostFiles?: Set<string>; also?: () => void }

export interface GoalState extends WorkspaceSnapshot {
  index: GoalIndex | null;
}

// The state before a change, as text (see snapshot()).
export interface Before {
  revision: number;
  index: GoalIndex | null;
  ids: Set<string>;
  shared: Set<string>;
  playbooks: Set<string>;
  // Goal -> the highest task number it gave out.
  lastNumbers: Map<string, number>;
  order: string[];
  goals: Map<string, string>;
  folders: string;
  // Goal -> its folder.
  places: Map<string, string>;
}

export function nodeIds(workspace: Workspace | null | undefined): Set<string> {
  const ids = new Set<string>();
  const walk = (node: GoalNode | undefined): void => { if (node?.id) ids.add(node.id); (node?.children || []).forEach(walk); };
  (workspace?.tabs || []).forEach(tab => walk(tab.tree));
  return ids;
}

export function validWorkspace(value: unknown, maxFileBytes?: number): value is Workspace {
  const workspace = value as Untrusted;
  if (!workspace || !Array.isArray(workspace.tabs) || workspace.tabs.length > 500) return false;
  if (workspace.folders !== undefined && !validFolders(workspace.folders)) return false;
  const ids = new Set<unknown>();
  let count = 0;
  function nodeValid(node: Untrusted, depth = 0): boolean {
    if (!node || depth > MAX_LEVELS || ++count > 20000 || !isSafeId(node.id) ||
      typeof node.title !== 'string' || node.title.length > 10000 || ids.has(node.id) ||
      (node.notes !== undefined && (typeof node.notes !== 'string' || node.notes.length > MAX_NOTES_LENGTH))) return false;
    if (!validPeople(node) || !validReview(node) || !validRules(node) || !validPlaybook(node)) return false;
    if (node.attachments !== undefined && !validAttachments(node.attachments, maxFileBytes)) return false;
    ids.add(node.id);
    return node.children === undefined || (Array.isArray(node.children) && node.children.every((child: Untrusted) => nodeValid(child, depth + 1)));
  }
  return workspace.tabs.every((tab: Untrusted) => {
    if (!tab || !isSafeId(tab.id) || ids.has(tab.id) || (tab.folderId !== undefined && !isSafeId(tab.folderId))) return false;
    ids.add(tab.id);
    return nodeValid(tab.tree as Untrusted);
  });
}

const foldersJson = (folders: Folder[] = []): string => JSON.stringify(folders.map(({ id, name }) => [id, name]));
const placesOf = (tabs: Tab[]): Map<string, string> => new Map(tabs.flatMap(tab => tab.folderId === undefined ? [] : [[tab.id, tab.folderId]]));

export const goalJson = (tab: Tab): string => JSON.stringify({ format: GOAL_FORMAT, id: tab.id, tree: tab.tree }, null, 2) + '\n';

// What a goal takes in the database.
export const goalBytes = (tree: GoalNode): number => Buffer.byteLength(JSON.stringify(tree));

// The goal without what is only a view of it: which branches are folded.
const content = (json: string): string => JSON.stringify(JSON.parse(json), (key, value) => key === 'collapsed' ? undefined : value);

// What was saved before a change, kept as text so in-place edits cannot alter it.
export function snapshot(state: GoalState): Before {
  const tabs = state.workspace?.tabs || [];
  return {
    revision: state.revision, index: state.index,
    shared: new Set(tabs.filter(tab => tab.tree.sharedIds).map(tab => tab.id)),
    playbooks: new Set(tabs.filter(isPlaybookTab).map(tab => tab.id)),
    lastNumbers: new Map(tabs.map(tab => [tab.id, lastNumberOf(tab.tree)])),
    ids: nodeIds(state.workspace), order: tabs.map(tab => tab.id),
    goals: new Map(tabs.map(tab => [tab.id, goalJson(tab)])),
    folders: foldersJson(state.workspace?.folders), places: placesOf(tabs),
  };
}

export interface GoalText { tab: Tab; json: string }

export interface SavePlan {
  goals: GoalText[];
  // The goals that differ from the saved ones.
  changed: GoalText[];
  // The goals that are in another folder than before, or in none anymore.
  moved: Set<string>;
  // Also of the folders.
  sameOrder: boolean;
  folders: Folder[];
  places: Map<string, string>;
}

// Gives new tasks their IDs, and finds which goals a save changes.
export function planSave(workspace: Workspace, before: Before, maxGoalBytes: number): SavePlan {
  for (const { id, tree } of workspace.tabs) {
    // A stale browser save or undo must not make a shared goal private, or lose its IDs.
    if (before.shared.has(id)) tree.sharedIds = true;
    const old = before.goals.get(id);
    if (old && !tree.code) adoptIds(tree, (JSON.parse(old) as Tab).tree);
    keepLastNumber(tree, before.lastNumbers.get(id) ?? 0);
  }
  assignShortIds(workspace);
  const goals = workspace.tabs.map(tab => ({ tab, json: goalJson(tab) }));
  // Older pages can list the same fields in another order.
  const isSame = (id: string, json: string): boolean => {
    const old = before.goals.get(id);
    return old !== undefined && (old === json || isDeepStrictEqual(JSON.parse(old), JSON.parse(json)));
  };
  const changed = goals.filter(({ tab, json }) => !before.index || !isSame(tab.id, json));
  for (const { tab } of changed) {
    const size = goalBytes(tab.tree);
    const old = size > maxGoalBytes ? before.goals.get(tab.id) : undefined;
    // One that was too big already, from before the limit, may get smaller step by step.
    if (size > maxGoalBytes && !(old && size < goalBytes((JSON.parse(old) as Tab).tree))) {
      throw new RefusedError(413, `Goal "${tab.tree.title.slice(0, 80)}" exceeds ${maxGoalBytes / 1024 / 1024} MB. Remove an attachment or split the goal.`);
    }
  }
  const sameOrder = Boolean(before.index) && JSON.stringify(goals.map(({ tab }) => tab.id)) === JSON.stringify(before.order) && foldersJson(workspace.folders) === before.folders;
  const places = placesOf(workspace.tabs);
  const moved = new Set(workspace.tabs.map(tab => tab.id).filter(id => places.get(id) !== before.places.get(id)));
  return { goals, changed, moved, sameOrder, folders: workspace.folders ?? [], places };
}

// The list of goals after a save, with the revisions used to merge saves made at the same time.
export function nextIndex(revision: number, { goals, changed, moved, sameOrder, folders, places }: SavePlan, before: Before, removed: Iterable<string>): GoalIndex {
  const meta = new Map((before.index?.goals || []).map(goal => [goal.id, goal]));
  const changedIds = new Set(changed.map(({ tab }) => tab.id));
  const deleted: Record<string, number> = { ...(before.index?.deleted || {}) };
  for (const id of removed) deleted[id] = revision;
  for (const { tab } of goals) delete deleted[tab.id];
  const savedAt = new Date().toISOString();
  return {
    revision, folders, places,
    orderChanged: sameOrder ? before.index!.orderChanged : revision,
    goals: goals.map(({ tab }) => {
      const previous = meta.get(tab.id);
      const isChanged = !previous || changedIds.has(tab.id);
      return { id: tab.id, changed: isChanged || moved.has(tab.id) ? revision : previous.changed, created: previous ? previous.created : revision, savedAt: isChanged ? savedAt : previous.savedAt };
    }),
    deleted: Object.fromEntries(Object.entries(deleted).sort((a, b) => b[1] - a[1]).slice(0, KEPT_DELETIONS)),
  };
}

// The goals as they were, for their history. Only folding a branch makes no version.
export function versionsBefore({ changed }: SavePlan, before: Before): Promise<NewVersion[]> {
  const meta = new Map((before.index?.goals || []).map(goal => [goal.id, goal]));
  return Promise.all(changed.flatMap(({ tab, json }) => {
    const previous = before.goals.get(tab.id);
    const entry = meta.get(tab.id);
    // A single-file workspace is backed up as a whole before it is taken over.
    return !entry || !previous || content(previous) === content(json) ? [] : [newVersion(tab.id, entry.savedAt, previous)];
  }));
}

// A browser that saved from an older revision still succeeds when nobody else changed the
// goals it changed: `changes` lists those goal IDs and whether it reordered goals.
function mergeByGoal(index: GoalIndex, current: Workspace, revision: number, workspace: Workspace, changes: { goals: string[]; order: boolean; folders: boolean }, maxFileBytes?: number): Workspace | null {
  const meta = new Map(index.goals.map(goal => [goal.id, goal]));
  const deletedAt = index.deleted;
  const mine = new Map(workspace.tabs.map(tab => [tab.id, tab]));
  const theirs = new Map(current.tabs.map(tab => [tab.id, tab]));
  const touched = new Set(changes.goals);
  for (const id of touched) {
    // Every saved goal has an entry in the index.
    if (theirs.has(id) ? meta.get(id)!.changed > revision : (deletedAt[id] ?? -1) > revision) return null;
  }
  if ((changes.order || changes.folders) && index.orderChanged > revision) return null;
  const extra = current.tabs.filter(tab => !mine.has(tab.id) && !touched.has(tab.id)).map(tab => tab.id);
  const order = changes.order
    ? [...workspace.tabs.map(tab => tab.id), ...extra]
    : [...current.tabs.map(tab => tab.id), ...workspace.tabs.filter(tab => !theirs.has(tab.id) && touched.has(tab.id)).map(tab => tab.id)];
  const tabs = [...new Set(order)].map(id => touched.has(id) ? mine.get(id) : theirs.get(id)).filter((tab): tab is Tab => Boolean(tab));
  const folders = changes.folders ? workspace.folders : current.folders;
  const merged: Workspace = { tabs, ...(folders ? { folders } : {}) };
  return validWorkspace(merged, maxFileBytes) ? merged : null;
}

// What to save when a page sends `workspace`, made from `revision`. Null: someone else saved first.
export function acceptSave(current: GoalState, revision: number, workspace: Workspace, changes?: WorkspaceChanges | null, maxFileBytes?: number): Workspace | null {
  // The hint is only for folders that were sent.
  const folders = Boolean(workspace.folders && changes?.folders);
  keepFolders(workspace, current.workspace);
  if (revision === current.revision) return workspace;
  const usable = changes && current.index && current.workspace && revision < current.revision && revision >= (current.index.oldest ?? 0) &&
    Array.isArray(changes.goals) && changes.goals.length <= 1000 && changes.goals.every(isSafeId);
  return usable ? mergeByGoal(current.index!, current.workspace!, revision, workspace, { goals: changes.goals as string[], order: Boolean(changes.order), folders }, maxFileBytes) : null;
}

// An earlier version of a goal, ready to replace the goal as it is now.
export function versionTree(workspace: Workspace, id: string, archived: Tab | null, maxFileBytes?: number): GoalNode | null {
  if (!archived || archived.id !== id) return null;
  const other = workspace.tabs.filter(tab => tab.id !== id);
  const restored = { tabs: [...other, archived] };
  if (!validWorkspace(restored, maxFileBytes)) throw new Error('This version conflicts with the current workspace.');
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
