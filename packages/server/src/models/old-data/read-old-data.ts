// Everything that Goaal without sign-in saved before it used the control and shard databases, whatever
// version saved it, in one form. It reads a data folder, or a backup of one, and changes nothing in it.
//
//   Goaal 1.5 to 2.0   goaal.db, and workspace.json with a marker
//   Goaal 1.1 to 1.4   workspace.json with a list of goals, goals/<goal-id>/goal.json, and files next to it
//   Goaal 1.0          the same, with goals/<goal-id>.json and chats.json
//   older, or a backup copied back   one workspace.json with every goal
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { assignShortIds, isSafeId } from '../../shared/short-ids.ts';
import type { GoalNode, Tab, Workspace } from '../../shared/types.ts';
import { errorCode, exists } from '../files.ts';
import { GOAL_FORMAT, validWorkspace } from '../goal-rules.ts';
import { validateThreads } from '../chat-schema.ts';
import type { ChatMessage, ChatThread } from '../chat-schema.ts';
import type { SharedChats } from '../chat-shared.ts';
import type { Team } from '../chat-team.ts';
import { teamContent } from '../chat-team.ts';
import type { GoalIndex } from '../sqlite/goal-tables.ts';
import type { NewVersion } from '../sqlite/version-tables.ts';
import { readGoaalDatabase } from './goaal-db.ts';
import { GOAL_FILE, GOALS_FOLDER, OLD_CHATS_FILE, readDeletedGoals, readOldFiles } from './old-files.ts';

export const WORKSPACE_FILE = 'workspace.json';
export const DATABASE_FILE = 'goaal.db';
export const INDEX_FORMAT = 'goaal-workspace-index';
const DATABASE_LAYOUT = 3;
// The control and shard databases. The older versions refuse a number they don't know.
export const LAYOUT_VERSION = 4;

// The work and chats of one goal. `earlier` holds messages of tasks that have no chat.
export interface OldChats { goalId: string; threads: ChatThread[]; earlier: Map<string, ChatMessage[]>; team: Team; shared: SharedChats }
export interface DeletedGoal extends Tab { revision: number }

export interface OldData {
  index: GoalIndex;
  tabs: Tab[];
  // Every goal that is deleted but still has something here.
  deleted: DeletedGoal[];
  // One for each goal that has any.
  chats: OldChats[];
  // Oldest first, for each goal.
  versions: NewVersion[];
  // What could not be read, and is not in the rest.
  problems: string[];
}

// Parsed JSON before it is checked: any property may hold anything.
type Untrusted = { [key: string]: unknown } | null | undefined;
type Goals = Pick<OldData, 'index' | 'tabs'>;

const RESTORE = 'Restore a backup from the backups folder first.';

async function readMarker(directory: string): Promise<Untrusted> {
  const file = join(directory, WORKSPACE_FILE);
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    if (error instanceof SyntaxError) throw new Error(`Invalid workspace file: ${file}. ${RESTORE}`);
    throw error;
  }
}

// none: nothing saved yet. moved: it is in the control and shard databases.
export type OldLayout = 'none' | 'moved' | 'files' | 'database' | 'single';

export async function layoutOf(directory: string): Promise<OldLayout> {
  const marker = await readMarker(directory);
  // Goaal 1.5 to 2.0 wrote the marker after the first save, so a crash in between left only the database.
  if (marker === undefined) return await exists(join(directory, DATABASE_FILE)) ? 'database' : 'none';
  if (marker?.format !== INDEX_FORMAT) return 'single';
  if (typeof marker.version === 'number' && marker.version > LAYOUT_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
  return marker.version === LAYOUT_VERSION ? 'moved' : marker.version === DATABASE_LAYOUT ? 'database' : 'files';
}

const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validIndex(index: Untrusted): index is { [key: string]: unknown } & GoalIndex {
  return Boolean(index && isRevision(index.revision) && isRevision(index.orderChanged) && Array.isArray(index.goals) && index.goals.length <= 500 &&
    index.goals.every((goal: Untrusted) => goal && isSafeId(goal.id) && isRevision(goal.changed) && isRevision(goal.created)) &&
    index.deleted && typeof index.deleted === 'object' && Object.values(index.deleted).every(isRevision));
}

async function readGoalFiles(directory: string): Promise<Goals> {
  const saved = await readMarker(directory);
  if (!validIndex(saved)) throw new Error(`Invalid workspace file: ${join(directory, WORKSPACE_FILE)}. ${RESTORE}`);
  const { revision, orderChanged, deleted, version } = saved;
  const goals = await Promise.all(saved.goals.map(async ({ id, changed, created }) => {
    const path = version === 2 ? join(directory, GOALS_FOLDER, id, GOAL_FILE) : join(directory, GOALS_FOLDER, `${id}.json`);
    try {
      const goal: Untrusted = JSON.parse(await readFile(path, 'utf8'));
      if (goal?.format !== GOAL_FORMAT || goal.id !== id) throw new SyntaxError('Another file.');
      return { entry: { id, changed, created, savedAt: (await stat(path)).mtime.toISOString() }, tab: { id, tree: goal.tree as GoalNode } };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw new Error(`Missing goal file: ${path}. ${RESTORE}`);
      if (error instanceof SyntaxError) throw new Error(`Invalid goal file: ${path}. ${RESTORE}`);
      throw error;
    }
  }));
  return { index: { revision, orderChanged, deleted, goals: goals.map(goal => goal.entry) }, tabs: goals.map(goal => goal.tab) };
}

// The goals in one file replace those that are there. `replaced` are the ones in goaal.db.
async function readSingleFile(directory: string, replaced: Goals | undefined): Promise<Goals> {
  const file = join(directory, WORKSPACE_FILE);
  const saved = await readMarker(directory);
  const tabs = (saved?.workspace as Untrusted)?.tabs;
  if (!isRevision(saved?.revision) || !Array.isArray(tabs)) throw new Error(`Invalid workspace file: ${file}. ${RESTORE}`);
  // Later than anything saved so far, so that open pages notice the restored goals.
  const revision = Math.max(saved.revision, (replaced?.index.revision ?? 0) + 1);
  const savedAt = (await stat(file)).mtime.toISOString();
  const goals = (tabs as Tab[]).map(tab => ({ id: tab?.id, changed: revision, created: revision, savedAt }));
  const kept = new Set(goals.map(goal => goal.id));
  const deleted = { ...replaced?.index.deleted, ...Object.fromEntries((replaced?.tabs ?? []).map(tab => [tab.id, revision])) };
  return {
    index: { revision, orderChanged: revision, goals, deleted: Object.fromEntries(Object.entries(deleted).filter(([id]) => !kept.has(id))) },
    tabs: (tabs as Tab[]).map(({ id, tree }) => ({ id, tree })),
  };
}

// Goals that were shared before Goaal 1.4 have to keep their task IDs. Only goal IDs are read, never keys.
async function sharedGoals(directory: string): Promise<Set<unknown>> {
  const state = await readFile(join(directory, 'shares.json'), 'utf8').then(text => JSON.parse(text) as Untrusted).catch(() => null);
  return new Set(Array.isArray(state?.shares) ? state.shares.map((entry: Untrusted) => entry?.tabId) : []);
}

// Gives every task its ID. Goals that change get a new revision, so that open pages read them again.
async function numberTasks({ index, tabs }: Goals, shared: Set<unknown>): Promise<void> {
  const before = new Map(tabs.map(tab => [tab.id, JSON.stringify(tab.tree)]));
  for (const { id, tree } of tabs) if (shared.has(id) && !tree.sharedIds) tree.sharedIds = true;
  assignShortIds({ tabs });
  const changed = new Set(tabs.filter(tab => JSON.stringify(tab.tree) !== before.get(tab.id)).map(tab => tab.id));
  if (!changed.size) return;
  index.revision++;
  for (const goal of index.goals) if (changed.has(goal.id)) goal.changed = index.revision;
}

// Two sets of chats of the same goal, such as when an earlier move stopped half-way. A task that has work
// or a chat in the first keeps it.
function mergeChats(first: OldChats, second: OldChats): OldChats {
  const known = new Set(first.threads.map(thread => thread.taskId));
  const threads = [...first.threads, ...second.threads.filter(thread => !known.has(thread.taskId))];
  for (const thread of threads) known.add(thread.taskId);
  const earlier = new Map([...second.earlier, ...first.earlier].filter(([taskId]) => !known.has(taskId)));
  const isEmpty = (team: Team) => teamContent(team) === teamContent({ ...team, agents: [], tasks: [], onCall: [] });
  return {
    goalId: first.goalId, threads, earlier, team: isEmpty(first.team) ? second.team : first.team,
    shared: first.shared.members.length || first.shared.tasks.length ? first.shared : second.shared,
  };
}

// One set of chats for each goal. A damaged file must not stop the rest, so chats that don't fit are left out.
function joinChats(all: OldChats[], problems: string[]): Map<string, OldChats> {
  const joined = new Map<string, OldChats>();
  const ids = new Set<string>();
  for (const found of all) {
    const first = joined.get(found.goalId);
    const next = first ? mergeChats(first, found) : found;
    const added = next.threads.filter(thread => !first?.threads.includes(thread));
    try {
      validateThreads(next.threads);
      const twice = added.find(thread => ids.has(thread.id));
      if (twice) throw new Error(`Duplicate chat ID: ${twice.id}`);
    } catch (error) {
      problems.push(`some chats of goal ${found.goalId} (${(error as Error).message})`);
      continue;
    }
    for (const thread of added) ids.add(thread.id);
    joined.set(found.goalId, next);
  }
  return joined;
}

// Null: nothing was saved. `directory` can be a backup of the data folder; `shares` is then where
// shares.json is.
export async function readOldData(directory: string, shares = directory): Promise<OldData | null> {
  const layout = await layoutOf(directory);
  if (layout === 'moved') return null;
  const path = join(directory, DATABASE_FILE);
  const hasDatabase = await exists(path);
  if (layout === 'database' && !hasDatabase) throw new Error(`Missing database: ${path}. ${RESTORE}`);
  // With the goals still in files, goaal.db is one that a move left half-way.
  const database = layout !== 'files' && hasDatabase ? readGoaalDatabase(path) : null;
  const files = database?.filesMoved ? null : await readOldFiles(directory);
  const goals = layout === 'files' ? await readGoalFiles(directory)
    : layout === 'single' ? await readSingleFile(directory, database ?? undefined)
    : database;
  // A first save that was cut off, or only the chats of Goaal 1.0.
  const nothing = !goals?.index.revision && !goals?.tabs.length;
  if (nothing && !files?.chats.length && !database?.chats.length) return null;
  const { index, tabs }: Goals = nothing ? { index: { revision: 0, orderChanged: 0, goals: [], deleted: {} }, tabs: [] } : goals!;
  const workspace: Workspace = { tabs };
  if (!nothing && !validWorkspace(workspace)) throw new Error(`Invalid workspace: ${join(directory, WORKSPACE_FILE)}. ${RESTORE}`);
  await numberTasks({ index, tabs }, await sharedGoals(shares));

  const problems = [...(files?.problems ?? [])];
  const chats = joinChats([...(database?.chats ?? []), ...(files?.chats ?? [])], problems);
  const versionIds = new Set<string>();
  const versions = [...(database?.versions ?? []), ...(files?.versions ?? [])].filter(({ goalId, id }) => {
    const key = `${goalId}/${id}`;
    return !versionIds.has(key) && Boolean(versionIds.add(key));
  });

  const saved = new Set(tabs.map(tab => tab.id));
  const trees = await readDeletedGoals(directory);
  const replaced = new Map((layout === 'single' ? database?.tabs ?? [] : []).map(tab => [tab.id, tab.tree]));
  const deletedIds = new Set([...Object.keys(index.deleted), ...trees.keys(), ...replaced.keys(), ...chats.keys(), ...versions.map(version => version.goalId)]);
  const deleted = [...deletedIds].filter(id => !saved.has(id)).flatMap((id): DeletedGoal[] => {
    const tree = replaced.get(id) ?? trees.get(id);
    const isGoal = validWorkspace({ tabs: [{ id, tree }] });
    // Known only as an ID: nothing is left of it.
    if (!isGoal && !trees.has(id) && !chats.has(id) && !versions.some(version => version.goalId === id)) return [];
    const title = versions.findLast(version => version.goalId === id)?.title || chats.get(id)?.threads[0]?.title || 'Deleted goal';
    return [{ id, revision: index.deleted[id] ?? index.revision, tree: isGoal ? tree as GoalNode : { id: `${id}_root`, title, completed: false, collapsed: false, deadline: null, children: [] } }];
  });
  // A page from before one of the others was deleted has to load everything again.
  const listed = new Set(deleted.map(goal => goal.id));
  const forgotten = Object.entries(index.deleted).filter(([id]) => !listed.has(id)).map(([, revision]) => revision);
  index.oldest = Math.max(0, ...forgotten);
  index.deleted = Object.fromEntries(deleted.map(goal => [goal.id, goal.revision]));
  return { index, tabs, deleted, chats: [...chats.values()], versions, problems };
}

// What a move reads, and so what its backup must hold.
export const OLD_ENTRIES = [WORKSPACE_FILE, DATABASE_FILE, GOALS_FOLDER, 'deleted', OLD_CHATS_FILE, 'attachments'];
