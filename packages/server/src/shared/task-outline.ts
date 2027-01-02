// What an agent reads to find its way: a short outline of a goal, and everything about one task. Shared by the
// server's tools and the web app's own copy of them. Whatever is missing from an answer, the answer says so.
import { attachedPlaybooks, isAttachedPlaybook, regularChildren } from './playbooks.ts';
import { parseTaskLinks, resolveTaskLink } from './task-links.ts';
import { ruleApplies } from './task-rules.ts';
import { measure, taskStates, usesReview } from './task-state.ts';
import type { TaskStanding, TaskState } from './task-state.ts';
import type { GoalNode, TaskRule, Workspace } from './types.ts';

// The ID that people see, and that every tool takes.
const idOf = (node: GoalNode): string => node.shortId ?? node.id;
const count = (node: GoalNode): number => (node.children ?? []).reduce((sum, child) => sum + count(child), 1);

// The rules on a task itself. Those of an attached playbook count for the task, also when its steps are done.
const rulesOn = (node: GoalNode): TaskRule[] => {
  const all = (item: GoalNode): TaskRule[] => [...item.rules ?? [], ...(item.children ?? []).flatMap(all)];
  return [...node.rules ?? [], ...attachedPlaybooks(node).flatMap(all)];
};

// How many rules are on a task. rulesToAgree: they wait for the user's OK.
interface RuleMarks { rules?: number; rulesToAgree?: number }
function ruleMarks(node: GoalNode): RuleMarks {
  const rules = rulesOn(node);
  const agreed = rules.filter(ruleApplies).length;
  return { ...(agreed ? { rules: agreed } : {}), ...(rules.length > agreed ? { rulesToAgree: rules.length - agreed } : {}) };
}

// Only a goal has a deadline, and it counts for every task in it.
export interface PathStep extends RuleMarks { taskId: string; title: string; deadline?: string }

// The goal and the tasks above a task, from the top down. Empty for the goal itself.
export function pathTo(root: GoalNode, nodeId: string): PathStep[] {
  const walk = (node: GoalNode, above: PathStep[]): PathStep[] | null => {
    if (node.id === nodeId) return above;
    for (const child of node.children ?? []) {
      const found = walk(child, [...above, { taskId: idOf(node), title: node.title, ...(node.deadline ? { deadline: node.deadline } : {}), ...ruleMarks(node) }]);
      if (found) return found;
    }
    return null;
  };
  return walk(root, []) ?? [];
}

export interface OutlineTask extends RuleMarks, Partial<Omit<TaskStanding, 'state'>> {
  taskId: string;
  title: string;
  state: TaskState;
  // As it is saved, so that assign_task can take it.
  assignee?: string;
  deadline?: string;
  reviewStep?: true;
  // An attached playbook: its children are the steps.
  playbook?: true;
  // How many finished tasks under it are not shown.
  finishedLeftOut?: number;
  children?: OutlineTask[];
}

// `finished`: also list what is done. `readTask`: how the caller reads one task in full.
export function outlineOf(root: GoalNode, top: GoalNode, { finished = false, readTask }: { finished?: boolean; readTask: string }): { leftOut: string; tree: OutlineTask } {
  const states = taskStates(root);
  let hidden = 0;
  const outline = (node: GoalNode): OutlineTask => {
    const children = node.children ?? [];
    const shown = finished ? children : children.filter(child => states.get(child.id) !== 'complete');
    const finishedLeftOut = children.reduce((sum, child) => shown.includes(child) ? sum : sum + count(child), 0);
    hidden += finishedLeftOut;
    const { state: _, ...progress } = node === top ? measure(node, usesReview(root)) : { state: null };
    return {
      taskId: idOf(node), title: node.title, state: states.get(node.id) ?? 'open', ...progress,
      ...(node.assignee ? { assignee: node.assignee } : {}),
      ...(node.deadline ? { deadline: node.deadline } : {}),
      ...(node.reviewStep ? { reviewStep: true as const } : {}),
      ...(isAttachedPlaybook(node) ? { playbook: true as const } : {}),
      ...ruleMarks(node),
      ...(finishedLeftOut ? { finishedLeftOut } : {}),
      ...(shown.length ? { children: shown.map(outline) } : {}),
    };
  };
  const tree = outline(top);
  const leftOut = [
    `This is a short outline, without notes, checkboxes, files and the text of rules. ${readTask}`,
    ...(hidden ? [`${hidden} finished task${hidden === 1 ? ' is' : 's are'} left out: finishedLeftOut says where. Pass finished true to list them.`] : []),
    'Pass detail full for everything at once, which can be very long.',
  ].join(' ');
  return { leftOut, tree };
}

export interface NamedTask { taskId: string; title: string; state: TaskState }
export type LinkedTaskView = NamedTask & { goal?: string } | { taskId: string; notFound: string };

// Everything about one task that is not about the work on it. It only looks in `workspace`, which holds what the
// caller may read: a link to anything else is not found, and the answer does not say why.
export function taskInFull(workspace: Workspace, root: GoalNode, node: GoalNode) {
  const states = new Map([[root.id, taskStates(root)]]);
  const linkedTasks = parseTaskLinks(node.notes).map((link): LinkedTaskView => {
    const found = resolveTaskLink(workspace, link, root.id);
    const goal = found && workspace.tabs.find(tab => tab.id === found.tabId)?.tree;
    if (!found || !goal) return { taskId: link, notFound: 'It was deleted, or you may not read it.' };
    if (!states.has(goal.id)) states.set(goal.id, taskStates(goal));
    return { taskId: found.shortId ?? found.nodeId, title: found.title, state: states.get(goal.id)!.get(found.nodeId) ?? 'open', ...(goal.id === root.id ? {} : { goal: found.goal }) };
  });
  return {
    notes: node.notes ?? '',
    ...(node.deadline ? { deadline: node.deadline } : {}),
    path: pathTo(root, node.id),
    // Attached playbooks have their own list, with their steps.
    subtasks: regularChildren(node).map((child): NamedTask & { subtasks?: number } => {
      const below = regularChildren(child).length;
      return { taskId: idOf(child), title: child.title, state: states.get(root.id)!.get(child.id) ?? 'open', ...(below ? { subtasks: below } : {}) };
    }),
    ...(linkedTasks.length ? { linkedTasks } : {}),
    ...(node.attachments?.length ? { files: node.attachments.map(({ id, name }) => ({ attachmentId: id, name })) } : {}),
  };
}
