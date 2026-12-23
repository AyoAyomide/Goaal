import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GoalNode, Tab, Workspace } from '../../app/src/types.ts';
import type { WorkspaceRepository } from './workspace-repository.ts';
import { dropSampleGoal, TEMPLATES } from '../../app/src/templates.ts';
import { relinkCopies } from '../../app/src/task-links.ts';
import { resolveIdArgs } from '../../app/src/short-ids.ts';
import { combinedProgress, editNotes, MAX_NOTES_LENGTH, noteChecks, NOTES_FORMAT, setAllChecks, TITLE_FORMAT } from '../../app/src/task-notes.ts';
import type { NoteCheck } from '../../app/src/task-notes.ts';
import { cloneAttachments } from '../../app/src/attachments.ts';
import { SEARCH_LIMIT, searchTasks } from '../../app/src/search.ts';

const id = z.string().min(1);
const title = z.string().trim().min(1).max(10000);
const tabId = id.optional().describe('Goal ID from list_goals: its tabId, or the short ID of any task in it. Required when several goals exist, except when a node ID identifies the goal.');
const nodeRef = id.describe('Task ID: the short ID shown in the app (id_12 or G7K2-4NX81P9J3M) or the internal node ID.');
const notes = z.string().max(MAX_NOTES_LENGTH).describe(NOTES_FORMAT);
const deadline = z.string().refine(value => Number.isFinite(Date.parse(value)), 'Use a valid ISO date/time').nullable();
// Errors say what to call next, for agents (MCP tool) and people (CLI command).
const LIST_GOALS_HINT = 'Call list_goals (goaal list in the CLI) to see goal IDs.';
export const FIND_TASK_HINT = 'Call search_tasks or get_goal_map (goaal search or goaal tree in the CLI) to find task IDs.';
// Adds FIND_TASK_HINT to the "Task not found" error a short ID lookup throws.
export function withTaskHint<T>(resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Task not found')) throw new Error(`${error.message}. ${FIND_TASK_HINT}`);
    throw error;
  }
}
const definition = <Shape extends z.ZodRawShape>(description: string, shape: Shape, readOnly = false, destructive = false) => ({
  description, schema: z.object(shape).strict(), readOnly, destructive,
});

export const GOAL_TOOLS = {
  list_goals: definition('List every goal with its ID (tabId), deadline and progress. Call this first.', {}, true),
  get_goal_map: definition('Read one goal and its whole task tree: titles, short IDs, notes and progress.', { tabId }, true),
  search_tasks: definition('Find tasks in every goal by words in their title or notes, or by short ID (id_12 or G7K2-4NX81P9J3M). Ignores case. Best matches first: the exact ID, then titles, then notes.', {
    query: z.string().trim().min(1).max(500).describe('Words to find, or a short ID such as id_12 or G7K2-4NX81P9J3M.'),
    limit: z.number().int().min(1).max(200).default(SEARCH_LIMIT),
  }, true),
  create_goal: definition('Create a goal. It starts empty: add only the tasks this goal needs. Use a template other than blank only when the user asks for one.', {
    title: title.optional(), template: z.enum(['blank', 'webapp', 'skill', 'fitness']).default('blank'), deadline: deadline.optional(),
  }),
  rename_goal: definition('Rename a saved goal.', { tabId, title }),
  close_goal: definition('Delete a goal and all its tasks. The last goal cannot be deleted.', { tabId: id }, false, true),
  set_deadline: definition('Set a goal deadline, or pass null to clear it.', { tabId, deadline }),
  add_task: definition('Add a task under a goal root or parent task. Split work with several parts into subtasks (parentId) instead of one long task. Also use it for follow-up work you find while doing a task: add it under that task (parentId).', { tabId, parentId: nodeRef.optional(), title: title.describe(TITLE_FORMAT), completed: z.boolean().default(false), notes: notes.optional() }),
  set_notes: definition("Replace a task's notes (plain text or Markdown). Ticked checkboxes count toward progress. Pass an empty string to clear.", { tabId, nodeId: nodeRef, notes }),
  add_note: definition('Add a paragraph of text or Markdown to the end of a task\'s notes, or a step to tick off with checkbox: true.', {
    tabId, nodeId: nodeRef, text: z.string().trim().min(1).max(2000), checkbox: z.boolean().default(false), done: z.boolean().default(false),
  }),
  check_note: definition("Tick or untick a checkbox in a task's notes by its number (1 = first checkbox). Omitting done toggles it.", {
    tabId, nodeId: nodeRef, item: z.number().int().min(1), done: z.boolean().optional(),
  }),
  rename_node: definition('Rename a task by ID.', { tabId, nodeId: nodeRef, title }),
  set_collapsed: definition('Collapse or expand a branch. Omitting collapsed toggles it.', { tabId, nodeId: nodeRef, collapsed: z.boolean().optional() }),
  toggle_task: definition('Complete or reopen a task and all its children. Omitting completed toggles it.', { tabId, nodeId: nodeRef, completed: z.boolean().optional() }),
  delete_node: definition('Delete a task and its descendants. Cannot delete a goal root.', { tabId, nodeId: nodeRef }, false, true),
  export_workspace: definition('Read the saved workspace as an importable JSON backup.', {}, true),
  import_workspace: definition('Import an exported workspace, a single goal.json file from a goal folder, or a goal tree. Append creates fresh IDs; replace overwrites the workspace (the previous one is backed up).', {
    data: z.record(z.string(), z.unknown()), mode: z.enum(['append_tab', 'replace']).default('append_tab'),
  }, false, true),
};

export type GoalToolName = keyof typeof GOAL_TOOLS;
type GoalToolInput<Name extends GoalToolName> = z.infer<(typeof GOAL_TOOLS)[Name]['schema']>;
type AllKeys<U> = U extends unknown ? keyof U : never;
type MergedArgs<U> = { [K in AllKeys<U>]?: U extends unknown ? (K extends keyof U ? U[K] : never) : never };
// Every field any goal tool accepts; each tool's schema decides which are present.
type GoalArgs = MergedArgs<Exclude<GoalToolInput<GoalToolName>, Record<string, never>>>;

export interface Progress {
  progress: number;
  completedLeaves: number;
  totalLeaves: number;
}

export type GoalSummary = Omit<GoalNode, 'children'> & Progress & {
  // The checkboxes in its notes.
  items?: NoteCheck[];
  children: GoalSummary[];
};

interface Found {
  node: GoalNode;
  parent: GoalNode | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
export const isGoalToolName = (name: string): name is GoalToolName => Object.hasOwn(GOAL_TOOLS, name);

export function progress(node: GoalNode): Progress {
  // Sub-tasks and ticked checkboxes both count; a task with neither uses its completed flag.
  const stats: Progress[] = (node.children || []).map(progress);
  const value = combinedProgress(node, stats.map(item => item.progress)) ?? (node.completed ? 100 : 0);
  if (!stats.length) return { progress: value, completedLeaves: value === 100 ? 1 : 0, totalLeaves: 1 };
  return {
    progress: value,
    completedLeaves: stats.reduce((sum, item) => sum + item.completedLeaves, 0),
    totalLeaves: stats.reduce((sum, item) => sum + item.totalLeaves, 0),
  };
}

function find(root: GoalNode, nodeId: string | undefined, parent: GoalNode | null = null): Found | null {
  if (root.id === nodeId) return { node: root, parent };
  for (const child of root.children || []) {
    const match = find(child, nodeId, root);
    if (match) return match;
  }
  return null;
}

function selectGoal(workspace: Workspace, args: GoalArgs): Tab {
  if (args.tabId) {
    const goal = workspace.tabs.find(tab => tab.id === args.tabId);
    if (!goal) throw new Error(`Goal not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
    return goal;
  }
  const nodeId = args.nodeId || args.parentId;
  if (nodeId) {
    const goal = workspace.tabs.find(tab => find(tab.tree, nodeId));
    if (!goal) throw new Error(`Task not found: ${nodeId}. ${FIND_TASK_HINT}`);
    return goal;
  }
  if (workspace.tabs.length === 1) return workspace.tabs[0];
  throw new Error(workspace.tabs.length ? `Several goals exist. Specify tabId (--tab in the CLI). ${LIST_GOALS_HINT}` : 'No goals yet. Call create_goal (goaal goal create in the CLI) first.');
}

function freshTree(node: unknown, depth = 0): GoalNode {
  if (!isRecord(node) || depth > 100 || typeof node.title !== 'string' || !node.title.trim() ||
      (node.children !== undefined && !Array.isArray(node.children))) throw new Error('Invalid imported task tree.');
  return {
    id: `node_${randomUUID()}`, title: title.parse(node.title), completed: Boolean(node.completed),
    ...(node.notes ? { notes: notes.parse(String(node.notes)) } : {}),
    ...(node.attachments !== undefined ? { attachments: cloneAttachments(node.attachments) } : {}),
    collapsed: Boolean(node.collapsed), deadline: node.deadline ? new Date(deadline.unwrap().parse(node.deadline)).toISOString() : null,
    children: (Array.isArray(node.children) ? node.children : []).map(child => freshTree(child, depth + 1)),
  };
}

function summary(node: GoalNode): GoalSummary {
  const items = noteChecks(node.notes);
  const { localId, sharedIds, ...task } = node;
  return { ...task, ...progress(node), ...(items.length ? { items } : {}), children: (node.children || []).map(summary) };
}

function execute(workspace: Workspace, name: GoalToolName, input: GoalArgs) {
  const args: GoalArgs = withTaskHint(() => resolveIdArgs(workspace, input));
  if (name === 'list_goals') {
    return { goals: workspace.tabs.map(tab => ({ tabId: tab.id, shortId: tab.tree.shortId, rootId: tab.tree.id, title: tab.tree.title, deadline: tab.tree.deadline || null, ...progress(tab.tree) })) };
  }
  if (name === 'search_tasks') {
    // The schema requires query and defaults limit.
    const results = searchTasks(workspace, args.query!, { limit: args.limit, isDone: node => progress(node).progress === 100 })
      .map(({ tabId, goal, shortId, nodeId, title, path, completed, match, snippet }) => ({ goal, tabId, shortId, nodeId, title, path, completed, match, ...(snippet ? { snippet } : {}) }));
    return { query: args.query!, results };
  }
  if (name === 'create_goal') {
    // The schema defaults template to blank.
    const tree = freshTree(TEMPLATES[args.template!]);
    if (args.title) tree.title = args.title;
    tree.deadline = args.deadline ? new Date(args.deadline).toISOString() : null;
    const tab = { id: `tab_${randomUUID()}`, tree };
    dropSampleGoal(workspace);
    workspace.tabs.push(tab);
    return { tabId: tab.id, rootId: tree.id, title: tree.title, deadline: tree.deadline };
  }
  if (name === 'import_workspace') {
    // The schema requires data.
    const data = args.data!;
    const found: unknown = data.workspace || data;
    const source: Record<string, unknown> = isRecord(found) ? found : {};
    // Accepts a workspace backup, a single goal.json file from a goal folder, or a bare task tree.
    const tabs: unknown[] | null = Array.isArray(source.tabs) ? source.tabs : source.tree ? [{ tree: source.tree }] : source.title ? [{ tree: source }] : null;
    if (!tabs?.length || tabs.length > 500) throw new Error('Expected a nonempty workspace or goal tree.');
    const originals = tabs.map(tab => isRecord(tab) ? tab.tree : undefined);
    const imported: Tab[] = originals.map(tree => ({ id: `tab_${randomUUID()}`, tree: freshTree(tree) }));
    workspace.tabs = args.mode === 'replace' ? imported : [...workspace.tabs, ...imported];
    relinkCopies(workspace, originals, imported.map(tab => tab.tree));
    return { tabCount: workspace.tabs.length, importedTabIds: imported.map(tab => tab.id) };
  }

  const tab = selectGoal(workspace, args);
  if (name === 'get_goal_map') return { tabId: tab.id, tree: summary(tab.tree) };
  if (name === 'rename_goal') {
    // The schema requires title.
    tab.tree.title = args.title!;
    return { tabId: tab.id, title: tab.tree.title };
  }
  if (name === 'close_goal') {
    if (workspace.tabs.length <= 1) throw new Error('Cannot close the last remaining goal.');
    workspace.tabs = workspace.tabs.filter(item => item.id !== tab.id);
    return { closedTabId: tab.id };
  }
  if (name === 'set_deadline') {
    tab.tree.deadline = args.deadline ? new Date(args.deadline).toISOString() : null;
    return { tabId: tab.id, deadline: tab.tree.deadline };
  }
  if (name === 'add_task') {
    const found = find(tab.tree, args.parentId || tab.tree.id);
    if (!found) throw new Error(`Parent task not found: ${args.parentId}. ${FIND_TASK_HINT}`);
    const node = freshTree({ title: args.title, completed: args.completed, notes: args.notes });
    found.node.children ??= [];
    found.node.children.push(node);
    found.node.collapsed = false;
    return { tabId: tab.id, parentId: found.node.id, added: node };
  }
  const found = find(tab.tree, args.nodeId);
  if (!found) throw new Error(`Task not found: ${args.nodeId}. ${FIND_TASK_HINT}`);
  // The schema requires title.
  if (name === 'rename_node') found.node.title = args.title!;
  if (name === 'set_notes' || name === 'add_note' || name === 'check_note') {
    const items = editNotes(found.node, name, args);
    return {
      tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, items,
      taskProgress: progress(found.node).progress, goalProgress: progress(tab.tree).progress,
    };
  }
  if (name === 'set_collapsed') found.node.collapsed = args.collapsed ?? !found.node.collapsed;
  if (name === 'toggle_task') {
    const completed = args.completed ?? progress(found.node).progress < 100;
    const mark = (node: GoalNode) => {
      node.completed = completed;
      if (node.notes) node.notes = setAllChecks(node.notes, completed);
      (node.children || []).forEach(mark);
    };
    mark(found.node);
    return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, completed, goalProgress: progress(tab.tree).progress };
  }
  if (name === 'delete_node') {
    if (!found.parent) throw new Error('Cannot delete a goal root; use close_goal.');
    found.parent.children = (found.parent.children || []).filter(child => child.id !== args.nodeId);
    return { tabId: tab.id, deletedNodeId: args.nodeId, deletedShortId: found.node.shortId, parentId: found.parent.id };
  }
  return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, collapsed: found.node.collapsed };
}

export type GoalToolResult = ReturnType<typeof execute> | { version: number; exportedAt: string; workspace: Workspace };

export async function callGoalTool(repository: WorkspaceRepository, name: 'get_goal_map', input?: unknown): Promise<{ tabId: string; tree: GoalSummary }>;
export async function callGoalTool(repository: WorkspaceRepository, name: string, input?: unknown): Promise<GoalToolResult>;
export async function callGoalTool(repository: WorkspaceRepository, name: string, input: unknown = {}): Promise<GoalToolResult> {
  if (!isGoalToolName(name)) throw new Error(`Unknown tool: ${name}`);
  const tool = GOAL_TOOLS[name];
  const args: GoalArgs = tool.schema.parse(input);
  // Backups carry image bytes inline so they can be imported on another machine.
  if (name === 'export_workspace') return { version: 2, exportedAt: new Date().toISOString(), workspace: await repository.attachments.inlineWorkspace((await repository.read()).workspace || { tabs: [] }) };
  if (tool.readOnly) return execute((await repository.read()).workspace || { tabs: [] }, name, args);
  return repository.update(workspace => execute(workspace, name, args));
}
