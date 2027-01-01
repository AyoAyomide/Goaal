// Puts a task, with everything under it, under another task of the same goal. The app, CLI and MCP server
// all move tasks here. The task itself does not change, so it keeps its ID, notes, files, chats and rules.
import { isAttachedPlaybook } from './playbooks.ts';
import { keepOwnWork, measure, settleEmptied, usesReview } from './task-state.ts';
import type { GoalNode } from './types.ts';

// How many levels a goal can have under it. A goal with more can't be saved.
export const MAX_LEVELS = 100;

const levelsUnder = (node: GoalNode): number => (node.children ?? []).reduce((most, child) => Math.max(most, 1 + levelsUnder(child)), 0);

function levelOf(root: GoalNode, id: string): number {
  let level = 0;
  for (let above = findParent(root, id); above; above = findParent(root, above.id)) level++;
  return level;
}

export function isInside(node: GoalNode, id: string): boolean {
  return node.id === id || (node.children ?? []).some(child => isInside(child, id));
}

function findParent(node: GoalNode, id: string): GoalNode | undefined {
  if (node.children?.some(child => child.id === id)) return node;
  for (const child of node.children ?? []) {
    const found = findParent(child, id);
    if (found) return found;
  }
  return undefined;
}

// The copy of a playbook that this task is in, or that it is.
function playbookAround(node: GoalNode, id: string): GoalNode | undefined {
  if (isAttachedPlaybook(node)) return isInside(node, id) ? node : undefined;
  for (const child of node.children ?? []) {
    const found = playbookAround(child, id);
    if (found) return found;
  }
  return undefined;
}

// An attached playbook shows only its own steps, and an update makes them anew. So another task can't go in there.
export const isForSteps = (root: GoalNode, node: GoalNode, parentId: string): boolean => {
  const copy = playbookAround(root, parentId);
  return copy !== undefined && (copy.id === node.id || !isInside(copy, node.id));
};

// position: its place under the new parent, from 1. Without one it goes last. Returns the parent it had.
export function moveTask(root: GoalNode, node: GoalNode, parent: GoalNode, position?: number): GoalNode {
  const from = findParent(root, node.id);
  if (!from) throw new Error('A goal cannot be moved, only the tasks in it.');
  if (isInside(node, parent.id)) throw new Error('A task cannot go under itself or one of its own subtasks.');
  if (isForSteps(root, node, parent.id)) throw new Error('A task cannot go into an attached playbook. Choose the task that the playbook is on, or change the playbook itself.');
  if (levelOf(root, parent.id) + 1 + levelsUnder(node) > MAX_LEVELS) throw new Error(`A goal can have up to ${MAX_LEVELS} levels of tasks. Choose a place higher up.`);
  const isDone = (task: GoalNode): boolean => measure(task, usesReview(root)).state === 'complete';
  const wasDone = isDone(from);
  keepOwnWork(parent, isDone(node));
  from.children = from.children!.filter(child => child.id !== node.id);
  parent.children ??= [];
  parent.children.splice(position === undefined ? parent.children.length : position - 1, 0, node);
  parent.collapsed = false;
  // A task without subtasks and checkboxes is done only when it says so. Its last part moved, but it is still
  // done, unless it was open before that part came.
  if (wasDone && from.ownWorkDone !== false && !from.children.length && !isDone(from)) from.completed = true;
  settleEmptied(from);
  return from;
}
