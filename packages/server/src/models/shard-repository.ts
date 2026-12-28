// Reads and saves the goals of one workspace in a shard. It follows the same rules as the goals in
// goaal.db (goal-rules.ts).
import RefusedError from '../errors/refusedError.ts';
import { acceptSave, nextIndex, nodeIds, planSave, snapshot, validWorkspace, versionsBefore, versionTree } from './goal-rules.ts';
import type { Before, GoalRepository, GoalState, SavedWorkspace } from './goal-rules.ts';
import { KEPT_VERSIONS, openVersion } from './goal-versions.ts';
import type { WorkspaceTables } from './sqlite/shard-tables.ts';
import type { WorkspaceFiles } from './workspace-files.ts';
import type { GoalNode, Workspace } from '../shared/types.ts';
import type { GoalLimits } from '../config.ts';

// Cloudflare stores at most 2 MB in one value. A goal is one value, and so is each version in
// its history.
const MAX_SHARD_GOAL_BYTES = 1.5 * 1024 * 1024;

export interface ShardRepository extends GoalRepository {
  // Removes the files that nothing used for a day. A file that could not be removed is tried again the next time.
  removeUnusedFiles(now: number): Promise<void>;
}

export function createShardRepository({ goals, versions }: Pick<WorkspaceTables, 'goals' | 'versions'>, files: WorkspaceFiles, limits: GoalLimits): ShardRepository {
  function readState(): GoalState {
    const { tabs, ...index } = goals.read();
    if (!index.revision) return { revision: 0, workspace: null, index: null };
    const workspace: Workspace = { tabs };
    if (!validWorkspace(workspace)) throw new Error('The saved goals are damaged.');
    return { revision: index.revision, workspace, index };
  }

  // One change at a time: a second one must not start while the first waits for something.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(action: () => T | Promise<T>): Promise<T> {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }
  const change = <T>(action: (state: GoalState, before: Before) => T | Promise<T>): Promise<T> => inOrder(() => {
    const state = readState();
    return action(state, snapshot(state));
  });

  // Someone over a limit can still edit and delete, but not add.
  function checkLimits(workspace: Workspace, before: Before): void {
    const goalCount = workspace.tabs.length;
    if (goalCount > limits.goals && goalCount > before.order.length) throw new RefusedError(413, `You can have ${limits.goals} goals here. Delete one to add another.`);
    const taskCount = nodeIds(workspace).size - goalCount;
    if (taskCount > limits.tasks && taskCount > before.ids.size - before.order.length) throw new RefusedError(413, `You can have ${limits.tasks} tasks here. Delete some to add more.`);
  }

  async function write(saved: SavedWorkspace, before: Before): Promise<void> {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    checkLimits(saved.workspace, before);
    await files.externalize(saved.workspace);
    files.checkNew(saved.workspace, before);
    const plan = planSave(saved.workspace, before, MAX_SHARD_GOAL_BYTES);
    if (plan.sameOrder && !plan.changed.length) {
      saved.revision = before.revision;
      return;
    }
    const kept = new Set(plan.goals.map(({ tab }) => tab.id));
    const removed = before.order.filter(id => !kept.has(id));
    const index = nextIndex(saved.revision, plan, before, removed);
    const added = await versionsBefore(plan, before);
    goals.save(before.revision, index, plan.changed.map(({ tab }) => tab), () => {
      for (const version of added) versions.add(version, KEPT_VERSIONS);
    });
  }

  async function versionOf(workspace: Workspace, id: string, version: string): Promise<GoalNode | null> {
    const saved = versions.read(id, version);
    return versionTree(workspace, id, saved && await openVersion(saved));
  }

  return {
    // In the queue, so that a file is never stored and removed at the same time.
    attachments: { save: bytes => inOrder(() => files.save(bytes)), read: files.read, inline: files.inline, inlineWorkspace: files.inlineWorkspace },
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
      if (found?.changed.length && !validWorkspace({ tabs: found.changed })) throw new Error('The saved goals are damaged.');
      return found;
    }),
    update: mutator => change(async (current, before) => {
      const workspace: Workspace = current.workspace ?? { tabs: [] };
      const result = await mutator(workspace);
      await write({ revision: current.revision + 1, workspace }, before);
      return result;
    }),
    compareAndSwap: (revision, workspace, changes) => change(async (current, before) => {
      const next = acceptSave(current, revision, workspace, changes);
      if (!next) return { conflict: true as const, saved: { revision: current.revision, workspace: current.workspace } };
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
    restoreGoal: (id, version, revision) => change(async (current, before) => {
      const goal = current.workspace?.tabs.find(tab => tab.id === id);
      if (!goal || current.revision !== revision) return null;
      const tree = await versionOf(current.workspace!, id, version);
      if (!tree) return null;
      goal.tree = tree;
      const saved: SavedWorkspace = { workspace: current.workspace!, revision: revision + 1 };
      await write(saved, before);
      return saved;
    }),
  };
}
