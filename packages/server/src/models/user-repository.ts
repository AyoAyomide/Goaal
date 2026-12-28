// Reads and saves the goals of one user on a server with sign-in. It follows the same rules as the goals
// on a computer (goal-rules.ts), with one database and no files.
import RefusedError from '../errors/refusedError.ts';
import { acceptSave, nextIndex, nodeIds, planSave, snapshot, validWorkspace, versionsBefore, versionTree } from './goal-rules.ts';
import type { Before, GoalRepository, GoalState, SavedWorkspace } from './goal-rules.ts';
import { KEPT_VERSIONS, openVersion } from './goal-versions.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createGoalTables } from './sqlite/goal-tables.ts';
import { createVersionTables } from './sqlite/version-tables.ts';
import type { GoalNode, Workspace } from '../shared/types.ts';
import type { GoalLimits } from '../config.ts';

// Cloudflare stores at most 2 MB in one value. A goal's history keeps each version as one value, and
// compressing hardly helps for some text.
const MAX_USER_GOAL_BYTES = 1.5 * 1024 * 1024;

const hasFiles = (node: GoalNode): boolean => Boolean(node.attachments?.length) || (node.children ?? []).some(hasFiles);

export function createUserRepository(database: SqlDatabase, limits: GoalLimits): GoalRepository {
  const goals = createGoalTables(database, 'the database of this user');
  const versions = createVersionTables(database);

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
    if (workspace.tabs.some(tab => hasFiles(tab.tree))) throw new RefusedError(422, 'Files on tasks are not available in the cloud yet. Remove them first.');
  }

  async function write(saved: SavedWorkspace, before: Before): Promise<void> {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    checkLimits(saved.workspace, before);
    const plan = planSave(saved.workspace, before, MAX_USER_GOAL_BYTES);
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
      // A deleted goal leaves nothing behind.
      for (const id of removed) versions.removeGoal(id);
    });
  }

  async function versionOf(workspace: Workspace, id: string, version: string): Promise<GoalNode | null> {
    const saved = versions.read(id, version);
    return versionTree(workspace, id, saved && await openVersion(saved));
  }

  return {
    // Files can't be saved here yet, so there is nothing to put back.
    attachments: { inlineWorkspace: async workspace => workspace },
    read: () => inOrder(() => {
      const { revision, workspace } = readState();
      return { revision, workspace };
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
