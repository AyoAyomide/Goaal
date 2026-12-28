// Whether a task is Open, in Review or Complete. The app, CLI and MCP server all ask here, so they
// always agree. Review is optional: it counts only in goals whose root has `reviewStep` on.
//
// `completed` alone still means what it always did, so older Goaal versions can read the goal.
// `review` is stored beside it:
//   waiting    finished, and waiting for the user to approve it or send it back
//   sent-back  sent back with every checkbox and subtask done, which would complete it again
import { checklistStats, combinedProgress, setAllChecks } from './task-notes.ts';
import type { GoalNode } from './types.ts';

export type TaskState = 'open' | 'review' | 'complete';
export const TASK_STATES = ['open', 'review', 'complete'] as const;
export const STATE_LABELS: Record<TaskState, string> = { open: 'Open', review: 'In review', complete: 'Done' };

export interface TaskStanding {
  state: TaskState;
  progress: number;
  completedLeaves: number;
  totalLeaves: number;
}

export const usesReview = (root: GoalNode | null | undefined): boolean => root?.reviewStep === true;

export function validReview(node: { review?: unknown; reviewStep?: unknown }): boolean {
  return (node.review === undefined || node.review === 'waiting' || node.review === 'sent-back')
    && (node.reviewStep === undefined || typeof node.reviewStep === 'boolean');
}

// Works out a task and everything under it. `visit` gets every task, children first; `finished` says
// all its parts are done (or, with no parts, that it was marked complete).
export function measure(node: GoalNode, reviewOn: boolean, visit?: (node: GoalNode, standing: TaskStanding, finished: boolean) => void): TaskStanding {
  const below = (node.children || []).map(child => measure(child, reviewOn, visit));
  const { done, total } = checklistStats(node.notes);
  const hasParts = below.length + total > 0;
  const finished = hasParts ? done === total && below.every(item => item.state === 'complete') : Boolean(node.completed);
  let state: TaskState = finished ? 'complete' : 'open';
  // Without parts, `completed` was set on purpose, perhaps by an older version or another member.
  if (reviewOn && node.review === 'waiting' && (hasParts || !finished)) state = 'review';
  else if (reviewOn && node.review === 'sent-back' && hasParts) state = 'open';
  const value = combinedProgress(node, below.map(item => item.progress)) ?? (node.completed ? 100 : 0);
  const standing: TaskStanding = {
    state,
    // 199 of 200 rounds to 100, but only a complete task may show it.
    progress: state === 'complete' ? 100 : Math.min(99, value),
    completedLeaves: below.length ? below.reduce((sum, item) => sum + item.completedLeaves, 0) : Number(state === 'complete'),
    totalLeaves: below.length ? below.reduce((sum, item) => sum + item.totalLeaves, 0) : 1,
  };
  visit?.(node, standing, finished);
  return standing;
}

// The state of every task in a goal, by ID.
export function taskStates(root: GoalNode): Map<string, TaskState> {
  const states = new Map<string, TaskState>();
  measure(root, usesReview(root), (node, { state }) => states.set(node.id, state));
  return states;
}

// Drops review marks that no longer mean anything, so they cannot come back later: on a completed
// task, and "sent back" once there is something left to do.
export function settleMark(node: GoalNode, state: TaskState, finished: boolean): void {
  if (node.review && (state === 'complete' || (node.review === 'sent-back' && !finished))) delete node.review;
}

export function settleReview(root: GoalNode): void {
  if (usesReview(root)) measure(root, true, (node, { state }, finished) => settleMark(node, state, finished));
}

// Completes or reopens a task and everything under it, ticking or clearing all their checkboxes.
export function markSubtree(node: GoalNode, completed: boolean): void {
  node.completed = completed;
  delete node.review;
  if (node.notes) node.notes = setAllChecks(node.notes, completed);
  for (const child of node.children || []) markSubtree(child, completed);
}

// Moves one task to a state. Review and Open leave its checkboxes and subtasks as they are, so a goal
// without Review refuses them: there, only markSubtree reopens a task, and it clears them.
export function setTaskState(root: GoalNode, node: GoalNode, state: TaskState): void {
  if (state !== 'complete' && usesReview(root)) {
    node.completed = false;
    node.review = state === 'review' ? 'waiting' : 'sent-back';
    settleReview(root);
  } else if (state === 'review') {
    throw new Error('Review is off for this goal. Complete the task instead, or ask your user to turn on the review step.');
  } else if (state === 'open') {
    throw new Error('Review is off for this goal, so a task cannot be sent back. To reopen it and clear its checkboxes and subtasks, use toggle_task (goaal task toggle --undone in the CLI).');
  } else markSubtree(node, true);
}

// Turns the review step on or off. Tasks in Review go back to the plain rule: Complete if all their
// checkboxes and subtasks are done, else Open. Returns how many tasks were in Review.
export function setReviewStep(root: GoalNode, on: boolean): number {
  const waiting = [...taskStates(root).values()].filter(state => state === 'review').length;
  if (on === usesReview(root)) return waiting;
  const clear = (node: GoalNode): void => { delete node.review; node.children?.forEach(clear); };
  clear(root);
  if (on) root.reviewStep = true;
  else delete root.reviewStep;
  return waiting;
}

export interface WorkLeft { state: TaskState; finished: boolean; ticked: number }

// How far a task is. Take it before an agent's edit, for reviewAfterEdit.
export function workLeft(root: GoalNode, node: GoalNode): WorkLeft {
  let finished = false;
  const { state } = measure(node, usesReview(root), (item, _standing, done) => { if (item === node) finished = done; });
  return { state, finished, ticked: checklistStats(node.notes).done };
}

// An agent's edit that leaves nothing to do in a task moves it to Review, not to Complete: it ticked
// the last checkbox, or removed the last open checkbox or subtask. A task that was sent back with
// everything done stays Open until something more is ticked. Call it after the edit.
export function reviewAfterEdit(root: GoalNode, node: GoalNode, before: WorkLeft): void {
  if (!usesReview(root) || before.state !== 'open') return;
  const now = workLeft(root, node);
  if (now.finished && (!before.finished || now.ticked > before.ticked)) setTaskState(root, node, 'review');
}
