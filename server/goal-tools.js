import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TEMPLATES } from '../src/templates.js';
import { resolveIdArgs } from '../src/short-ids.js';
import { combinedProgress, editNotes, MAX_NOTES_LENGTH, parseNotes, setAllChecks } from '../src/task-notes.js';
import { cloneAttachments } from '../src/attachments.js';

const id = z.string().min(1);
const title = z.string().trim().min(1).max(10000);
const tabId = id.optional().describe('Goal ID from list_goals: its tabId, or the short ID (id_N) of any task in it. Required when several goals exist, except when a node ID identifies the goal.');
const nodeRef = id.describe('Task ID: the short ID shown in the app (id_12) or the internal node ID.');
const notes = z.string().max(MAX_NOTES_LENGTH).describe('One item per line: "- text" for a bullet sentence, "- [ ] text" for an open checkbox, "- [x] text" for a ticked one.');
const deadline = z.string().refine(value => Number.isFinite(Date.parse(value)), 'Use a valid ISO date/time').nullable();
const definition = (description, shape, readOnly = false, destructive = false) => ({
  description, schema: z.object(shape).strict(), readOnly, destructive,
});

export const GOAL_TOOLS = {
  list_goals: definition('List saved goals, IDs, deadlines, and progress. Does not need the browser or Vite.', {}, true),
  get_goal_map: definition('Read a saved goal and its complete task tree.', { tabId }, true),
  create_goal: definition('Create a goal using the same templates as the app.', {
    title: title.optional(), template: z.enum(['blank', 'webapp', 'skill', 'fitness']).default('blank'), deadline: deadline.optional(),
  }),
  rename_goal: definition('Rename a saved goal.', { tabId, title }),
  close_goal: definition('Delete a goal and all its tasks. The last goal cannot be removed.', { tabId: id }, false, true),
  set_deadline: definition('Set a goal deadline, or pass null to clear it.', { tabId, deadline }),
  add_task: definition('Add a task under a goal root or parent task.', { tabId, parentId: nodeRef.optional(), title, completed: z.boolean().default(false), notes: notes.optional() }),
  set_notes: definition("Replace a task's notes: its list of bullet sentences and checkboxes. Ticked checkboxes count toward progress. Pass an empty string to clear.", { tabId, nodeId: nodeRef, notes }),
  add_note: definition('Add a bullet sentence, or a checkbox with checkbox: true, to the end of a task\'s notes.', {
    tabId, nodeId: nodeRef, text: z.string().trim().min(1).max(2000), checkbox: z.boolean().default(false), done: z.boolean().default(false),
  }),
  check_note: definition("Tick or untick a checkbox in a task's notes by its number (1 = first item). Omitting done toggles it.", {
    tabId, nodeId: nodeRef, item: z.number().int().min(1), done: z.boolean().optional(),
  }),
  rename_node: definition('Rename a task or milestone by ID.', { tabId, nodeId: nodeRef, title }),
  set_collapsed: definition('Collapse or expand a branch. Omitting collapsed toggles it.', { tabId, nodeId: nodeRef, collapsed: z.boolean().optional() }),
  toggle_task: definition('Complete or reopen a task and all its children. Omitting completed toggles it.', { tabId, nodeId: nodeRef, completed: z.boolean().optional() }),
  delete_node: definition('Delete a task and its descendants. Cannot delete a goal root.', { tabId, nodeId: nodeRef }, false, true),
  export_workspace: definition('Read the saved workspace as an importable JSON backup.', {}, true),
  import_workspace: definition('Import an exported workspace or goal tree. Append creates fresh IDs; replace overwrites the workspace.', {
    data: z.record(z.string(), z.unknown()), mode: z.enum(['append_tab', 'replace']).default('append_tab'),
  }, false, true),
};

export function progress(node) {
  // Sub-tasks and ticked checkboxes both count; a task with neither uses its completed flag.
  const stats = (node.children || []).map(progress);
  const value = combinedProgress(node, stats.map(item => item.progress)) ?? (node.completed ? 100 : 0);
  if (!stats.length) return { progress: value, completedLeaves: value === 100 ? 1 : 0, totalLeaves: 1 };
  return {
    progress: value,
    completedLeaves: stats.reduce((sum, item) => sum + item.completedLeaves, 0),
    totalLeaves: stats.reduce((sum, item) => sum + item.totalLeaves, 0),
  };
}

function find(root, nodeId, parent = null) {
  if (root.id === nodeId) return { node: root, parent };
  for (const child of root.children || []) {
    const match = find(child, nodeId, root);
    if (match) return match;
  }
  return null;
}

function selectGoal(workspace, args) {
  if (args.tabId) {
    const goal = workspace.tabs.find(tab => tab.id === args.tabId);
    if (!goal) throw new Error(`Goal not found: ${args.tabId}`);
    return goal;
  }
  const nodeId = args.nodeId || args.parentId;
  if (nodeId) {
    const goal = workspace.tabs.find(tab => find(tab.tree, nodeId));
    if (!goal) throw new Error(`Node not found: ${nodeId}`);
    return goal;
  }
  if (workspace.tabs.length === 1) return workspace.tabs[0];
  throw new Error(workspace.tabs.length ? 'Several goals exist. Specify tabId (--tab in the CLI) from list_goals.' : 'No goals yet. Create a goal first.');
}

function freshTree(node, depth = 0) {
  if (!node || depth > 100 || typeof node.title !== 'string' || !node.title.trim() ||
      (node.children !== undefined && !Array.isArray(node.children))) throw new Error('Invalid imported task tree.');
  return {
    id: `node_${randomUUID()}`, title: title.parse(node.title), completed: Boolean(node.completed),
    ...(node.notes ? { notes: notes.parse(String(node.notes)) } : {}),
    ...(node.attachments !== undefined ? { attachments: cloneAttachments(node.attachments) } : {}),
    collapsed: Boolean(node.collapsed), deadline: node.deadline ? new Date(deadline.parse(node.deadline)).toISOString() : null,
    children: (node.children || []).map(child => freshTree(child, depth + 1)),
  };
}

function summary(node) {
  const items = parseNotes(node.notes).map((item, index) => ({ item: index + 1, ...item }));
  return { ...node, ...progress(node), ...(items.length ? { items } : {}), children: (node.children || []).map(summary) };
}

function execute(workspace, name, input) {
  const args = resolveIdArgs(workspace, input);
  if (name === 'list_goals') {
    return { goals: workspace.tabs.map(tab => ({ tabId: tab.id, shortId: tab.tree.shortId, rootId: tab.tree.id, title: tab.tree.title, deadline: tab.tree.deadline || null, ...progress(tab.tree) })) };
  }
  if (name === 'create_goal') {
    const tree = freshTree(TEMPLATES[args.template]);
    if (args.title) tree.title = args.title;
    tree.deadline = args.deadline ? new Date(args.deadline).toISOString() : null;
    const tab = { id: `tab_${randomUUID()}`, tree };
    workspace.tabs.push(tab);
    return { tabId: tab.id, rootId: tree.id, title: tree.title, deadline: tree.deadline };
  }
  if (name === 'import_workspace') {
    const source = args.data.workspace || args.data;
    const tabs = Array.isArray(source.tabs) ? source.tabs : source.title ? [{ tree: source }] : null;
    if (!tabs?.length || tabs.length > 500) throw new Error('Expected a nonempty workspace or goal tree.');
    const imported = tabs.map(tab => ({ id: `tab_${randomUUID()}`, tree: freshTree(tab.tree) }));
    workspace.tabs = args.mode === 'replace' ? imported : [...workspace.tabs, ...imported];
    return { tabCount: workspace.tabs.length, importedTabIds: imported.map(tab => tab.id) };
  }

  const tab = selectGoal(workspace, args);
  if (name === 'get_goal_map') return { tabId: tab.id, tree: summary(tab.tree) };
  if (name === 'rename_goal') {
    tab.tree.title = args.title;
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
    if (!found) throw new Error(`Parent node not found: ${args.parentId}`);
    const node = freshTree({ title: args.title, completed: args.completed, notes: args.notes });
    found.node.children ??= [];
    found.node.children.push(node);
    found.node.collapsed = false;
    return { tabId: tab.id, parentId: found.node.id, added: node };
  }
  const found = find(tab.tree, args.nodeId);
  if (!found) throw new Error(`Node not found: ${args.nodeId}`);
  if (name === 'rename_node') found.node.title = args.title;
  if (['set_notes', 'add_note', 'check_note'].includes(name)) {
    const items = editNotes(found.node, name, args);
    return {
      tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, items,
      taskProgress: progress(found.node).progress, goalProgress: progress(tab.tree).progress,
    };
  }
  if (name === 'set_collapsed') found.node.collapsed = args.collapsed ?? !found.node.collapsed;
  if (name === 'toggle_task') {
    const completed = args.completed ?? progress(found.node).progress < 100;
    const mark = node => {
      node.completed = completed;
      if (node.notes) node.notes = setAllChecks(node.notes, completed);
      (node.children || []).forEach(mark);
    };
    mark(found.node);
    return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, completed, goalProgress: progress(tab.tree).progress };
  }
  if (name === 'delete_node') {
    if (!found.parent) throw new Error('Cannot delete a goal root; use close_goal.');
    found.parent.children = found.parent.children.filter(child => child.id !== args.nodeId);
    return { tabId: tab.id, deletedNodeId: args.nodeId, deletedShortId: found.node.shortId, parentId: found.parent.id };
  }
  return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, collapsed: found.node.collapsed };
}

export async function callGoalTool(repository, name, input = {}) {
  const tool = GOAL_TOOLS[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  const args = tool.schema.parse(input);
  // Backups carry image bytes inline so they can be imported on another machine.
  if (name === 'export_workspace') return { version: 2, exportedAt: new Date().toISOString(), workspace: await repository.attachments.inlineWorkspace((await repository.read()).workspace || { tabs: [] }) };
  if (tool.readOnly) return execute((await repository.read()).workspace || { tabs: [] }, name, args);
  return repository.update(workspace => execute(workspace, name, args));
}
