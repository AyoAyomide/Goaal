// Reads and saves the goals of one workspace in a shard. The rules are in goal-rules.ts.
import ChangedError from '../errors/changedError.ts';
import RefusedError from '../errors/refusedError.ts';
import { acceptSave, goalBytes, nextIndex, nodeIds, planSave, snapshot, validWorkspace, versionsBefore, versionTree } from './goal-rules.ts';
import type { Before, GoalRepository, GoalState, SavedWorkspace, UpdateOptions } from './goal-rules.ts';
import { openVersion } from './goal-versions.ts';
import type { WorkspaceTables } from './sqlite/shard-tables.ts';
import type { WorkspaceFiles } from './workspace-files.ts';
import { MAX_GOAL_BYTES } from '../shared/attachments.ts';
import { settleFolders } from '../shared/folders.ts';
import { playbookTabs, regularTabs } from '../shared/playbooks.ts';
import type { Folder, GoalNode, Tab, Workspace } from '../shared/types.ts';
import { RESERVE } from '../config.ts';
import type { GoalLimits, Kept } from '../config.ts';

export interface ShardRepository extends GoalRepository {
  // Removes the files that nothing used for a day. A file that could not be removed is tried again the next time.
  removeUnusedFiles(now: number): Promise<void>;
  // After the changes that wait already, and before later ones.
  inOrder<T>(action: () => T | Promise<T>): Promise<T>;
}

// Copies that the server makes around a save: see node/databases.ts.
export interface Copies {
  // Before a change to goals that are saved already.
  beforeSave?(): Promise<void>;
  // Before a change that removes goals or tasks. `tabs`: all goals as they are.
  beforeRemoval?(revision: number, tabs: Tab[]): Promise<void>;
}

// What the server must know of a shard, to do its work in the background.
export interface Hooks extends Copies {
  // There are new versions for models/history.ts.
  historyWaits?(): void;
  oldestBackup?(): Promise<number>;
  // How to reach the relay for shared goals, when it is not over the internet.
  relayFetch?(workspaceId: string): typeof globalThis.fetch;
}

const MAX_TRIES = 20;
const MB = 1024 * 1024;

export function createShardRepository({ goals, versions }: Pick<WorkspaceTables, 'goals' | 'versions'>, files: WorkspaceFiles, { limits, kept: { versions: keptVersions } }: { limits: GoalLimits; kept: Kept }, copies: Hooks = {}): ShardRepository {
  // Only where there can be folders, so that whoever reads the goals knows that.
  const foldersHere = (folders: Folder[] = []): { folders?: Folder[] } => limits.folders || folders.length ? { folders } : {};

  function readState(): GoalState {
    const { tabs, ...index } = goals.read();
    if (!index.revision) return { revision: 0, workspace: null, index: null };
    const workspace: Workspace = { tabs, ...foldersHere(index.folders) };
    if (!validWorkspace(workspace, limits.maxFileBytes)) throw new Error('The saved goals are damaged.');
    return { revision: index.revision, workspace, index };
  }

  // One change at a time: a second one must not start while the first waits for something.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(action: () => T | Promise<T>): Promise<T> {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }
  const change = <T>(action: (state: GoalState, before: Before) => T | Promise<T>): Promise<T> => inOrder(async () => {
    for (let tries = 1; ; tries++) {
      const state = readState();
      try { return await action(state, snapshot(state)); }
      // The queue is only for this process, and another one can use the same databases.
      catch (error) { if (!(error instanceof ChangedError) || tries === MAX_TRIES) throw error; }
    }
  });

  // Someone over a limit can still edit and delete, but not add.
  function checkLimits(workspace: Workspace, before: Before): void {
    const goalCount = regularTabs(workspace.tabs).length;
    const beforeGoals = before.order.length - before.playbooks.size;
    if (goalCount > limits.goals && goalCount > beforeGoals) throw new RefusedError(413, `You can have ${limits.goals} goals here. Delete one to add another.`);
    const playbookCount = playbookTabs(workspace.tabs).length;
    if (playbookCount > limits.playbooks && playbookCount > before.playbooks.size) throw new RefusedError(413, `You can have ${limits.playbooks} playbooks here. Delete one to add another.`);
    const taskCount = nodeIds(workspace).size - workspace.tabs.length;
    const folderCount = workspace.folders?.length ?? 0;
    if (folderCount > limits.folders && folderCount > (JSON.parse(before.folders) as unknown[]).length) {
      throw new RefusedError(413, limits.folders ? `You can have ${limits.folders} folders here. Delete one to add another.` : 'Drafts have no folders. Folders are for workspaces.');
    }
    if (taskCount > limits.tasks && taskCount > before.ids.size - before.order.length) throw new RefusedError(413, `You can have ${limits.tasks} tasks here. Delete some to add more.`);
  }

  function checkSize(tabs: Tab[], before: Before, adds: boolean): void {
    if (limits.goalBytes === Infinity) return;
    const sum = (goals: Tab[]): number => goals.reduce((bytes, { tree }) => bytes + goalBytes(tree), 0);
    const size = sum(tabs);
    if (size > limits.goalBytes * (adds ? 1 : 1 + RESERVE) && size > sum([...before.goals.values()].map(json => JSON.parse(json) as Tab))) {
      throw new RefusedError(413, `All your goals together can be ${(limits.goalBytes / MB).toFixed(1)} MB, without images. Delete goals or tasks you no longer need to make room.`);
    }
  }

  async function write(saved: SavedWorkspace, before: Before, { history = true, lostFiles, also }: UpdateOptions = {}): Promise<void> {
    if (!validWorkspace(saved.workspace, limits.maxFileBytes)) throw new Error('Invalid workspace: check goal IDs, titles, folders, and task trees.');
    settleFolders(saved.workspace);
    const { folders } = saved.workspace;
    delete saved.workspace.folders;
    Object.assign(saved.workspace, foldersHere(folders));
    checkLimits(saved.workspace, before);
    await files.externalize(saved.workspace);
    files.checkNew(saved.workspace, before, lostFiles);
    const plan = planSave(saved.workspace, before, MAX_GOAL_BYTES);
    if (plan.sameOrder && !plan.changed.length && !plan.moved.size) {
      saved.revision = before.revision;
      return;
    }
    checkSize(saved.workspace.tabs, before, [...nodeIds(saved.workspace)].some(id => !before.ids.has(id)));
    if (before.revision) {
      await copies.beforeSave?.();
      const next = nodeIds(saved.workspace);
      if (copies.beforeRemoval && [...before.ids].some(id => !next.has(id))) {
        await copies.beforeRemoval(before.revision, before.order.map(id => ({ id, tree: (JSON.parse(before.goals.get(id)!) as Tab).tree })));
      }
    }
    const kept = new Set(plan.goals.map(({ tab }) => tab.id));
    const removed = before.order.filter(id => !kept.has(id));
    const index = nextIndex(saved.revision, plan, before, removed);
    const added = history ? await versionsBefore(plan, before) : [];
    goals.save(before.revision, index, plan.changed.map(({ tab }) => tab), () => {
      for (const version of added) versions.add(version, keptVersions);
      also?.();
    });
    if (added.length) copies.historyWaits?.();
  }

  async function versionOf(workspace: Workspace, id: string, version: string): Promise<GoalNode | null> {
    const saved = versions.read(id, version);
    const goal = saved && (saved.goal ?? await files.readHistory(saved.file));
    return versionTree(workspace, id, goal && await openVersion(goal), limits.maxFileBytes);
  }

  return {
    inOrder,
    // In the queue, so that a file is never stored and removed at the same time.
    attachments: { save: bytes => inOrder(() => files.save(bytes)), read: files.read, head: files.head, inline: files.inline, inlineWorkspace: files.inlineWorkspace },
    async removeUnusedFiles(now) {
      let failed: unknown;
      // Each file is one step in the queue, so that nobody waits long.
      for (const sha256 of await inOrder(() => files.unused(now))) await inOrder(() => files.remove(sha256, now)).catch(error => { failed ??= error; });
      if (failed) throw failed;
    },
    read: () => inOrder(() => {
      const { revision, workspace } = readState();
      return { revision, workspace };
    }),
    readSince: since => inOrder(() => {
      const found = goals.readSince(since);
      if (found?.changed.length && !validWorkspace({ tabs: found.changed }, limits.maxFileBytes)) throw new Error('The saved goals are damaged.');
      return found && { ...found, folders: undefined, ...foldersHere(found.folders) };
    }),
    update: (mutator, options) => change(async (current, before) => {
      const workspace: Workspace = current.workspace ?? { tabs: [], ...foldersHere() };
      const result = await mutator(workspace);
      await write({ revision: current.revision + 1, workspace }, before, options);
      return result;
    }),
    compareAndSwap: (revision, sent, changes, prepare) => change(async (current, before) => {
      const workspace = prepare ? structuredClone(sent) : sent;
      prepare?.(workspace, current.workspace);
      const next = acceptSave(current, revision, workspace, changes, limits.maxFileBytes);
      if (!next) return { conflict: true as const, saved: { revision: current.revision, workspace: current.workspace } };
      // Only now: what `prepare` put back can be in the way of an old version, and then that is a conflict.
      if (prepare && !validWorkspace(next, limits.maxFileBytes)) throw new RefusedError(400, 'Invalid workspace.');
      const saved: SavedWorkspace = { revision: current.revision + 1, workspace: next };
      await write(saved, before);
      return { conflict: false as const, saved };
    }),
    goalHistory: (id, version) => change(async ({ workspace, revision }) => {
      if (!workspace?.tabs.some(tab => tab.id === id)) return null;
      if (!version) return { versions: versions.list(id) };
      const tree = await versionOf(workspace, id, version);
      return tree ? { version, revision, tree } : null;
    }),
    restoreGoal: (id, version, revision, prepare) => change(async (current, before) => {
      const goal = current.workspace?.tabs.find(tab => tab.id === id);
      if (!goal || current.revision !== revision) return null;
      const tree = await versionOf(current.workspace!, id, version);
      if (!tree) return null;
      prepare?.(tree, current.workspace!);
      goal.tree = tree;
      const saved: SavedWorkspace = { workspace: current.workspace!, revision: revision + 1 };
      await write(saved, before);
      return saved;
    }),
  };
}
