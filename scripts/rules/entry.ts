// What the Rust program runs in QuickJS: every shared rule, called by name with JSON.
// scripts/build-rules.ts bundles this file, and packages/cli/rules builds the bundle into the program.
import * as agentIdentity from '../../packages/server/src/shared/agent-identity.ts';
import * as attachments from '../../packages/server/src/shared/attachments.ts';
import * as contentNotice from '../../packages/server/src/shared/content-notice.ts';
import * as memberProfile from '../../packages/server/src/shared/member-profile.ts';
import * as merge from '../../packages/server/src/shared/merge.ts';
import * as search from '../../packages/server/src/shared/search.ts';
import * as shortIds from '../../packages/server/src/shared/short-ids.ts';
import * as taskLinks from '../../packages/server/src/shared/task-links.ts';
import * as taskNotes from '../../packages/server/src/shared/task-notes.ts';
import * as taskPeople from '../../packages/server/src/shared/task-people.ts';
import * as taskRules from '../../packages/server/src/shared/task-rules.ts';
import * as taskState from '../../packages/server/src/shared/task-state.ts';
import * as templates from '../../packages/server/src/shared/templates.ts';
import type { GoalNode, Tab, Workspace } from '../../packages/server/src/shared/types.ts';

// The parts of tasks that packages/cli/store does not check itself.
type Details = Parameters<typeof taskPeople.validPeople>[0] & Parameters<typeof taskState.validReview>[0] & { rules?: unknown; attachments?: unknown };
const validDetails = (tasks: Details[]): boolean => tasks.every(task =>
  taskPeople.validPeople(task) && taskState.validReview(task) && taskRules.validRules(task) && (task.attachments === undefined || attachments.validAttachments(task.attachments)));
// Limits that the Rust program checks itself. A test there compares them.
const limits = () => ({ notes: taskNotes.MAX_NOTES_LENGTH, goalBytes: attachments.MAX_GOAL_BYTES, imageBytes: attachments.MAX_IMAGE_BYTES, textBytes: attachments.MAX_TEXT_BYTES, attachments: attachments.MAX_ATTACHMENTS });

// Dates that people type, such as "5 May 2026" or a time without a zone. packages/cli/base reads plain ISO dates itself.
const parseDate = (text: string): number | null => { const time = Date.parse(text); return Number.isFinite(time) ? time : null; };

// Texts that the Rust program has a copy of. A test there compares them.
const texts = () => ({ storedContent: contentNotice.STORED_CONTENT_NOTICE, sampleTab: templates.SAMPLE_TAB_PREFIX });

const template = (name: keyof typeof templates.TEMPLATES): GoalNode => templates.TEMPLATES[name];

// The state of every task in a goal, by ID.
const statesById = (root: GoalNode): Record<string, string> => Object.fromEntries(taskState.taskStates(root));
// For a rule that takes a goal and one of its tasks: the task has to be the one inside the goal.
const inGoal = (root: GoalNode, nodeId: string, name: string, ...args: unknown[]): unknown => {
  const find = (node: GoalNode): GoalNode | undefined => node.id === nodeId ? node : node.children?.map(find).find(Boolean);
  return (rules[name] as (...args: unknown[]) => unknown)(root, find(root), ...args);
};

// What measure() says about each task of a goal, parents first, with the checkboxes of its notes.
const standings = (root: GoalNode, reviewOn: boolean): unknown[] => {
  const found = new Map<GoalNode, taskState.TaskStanding>();
  taskState.measure(root, reviewOn, (node, standing) => found.set(node, standing));
  const list = (node: GoalNode): unknown[] => [{ standing: found.get(node), items: taskNotes.noteChecks(node.notes) }, ...(node.children ?? []).flatMap(list)];
  return list(root);
};

// searchTasks in one goal, so that not all goals have to be in this engine at once.
const searchGoal = (tab: Tab, query: string, options: search.SearchOptions): search.SearchResult[] => {
  let states: Map<string, taskState.TaskState> | undefined;
  return search.searchTasks({ tabs: [tab] } as Workspace, query, { ...options, stateOf: node => (states ??= taskState.taskStates(tab.tree)).get(node.id) ?? 'open' });
};

// relinkCopies for goals that are already in the workspace.
const relinkImported = (workspace: Workspace, originals: unknown[], tabIds: string[]): void =>
  taskLinks.relinkCopies(workspace, originals, tabIds.map(id => workspace.tabs.find(tab => tab.id === id)!.tree));

const rules: Record<string, unknown> = {
  validDetails, limits, parseDate, texts, template, inGoal, standings, searchGoal, relinkImported,
  statesById, contentNotice: () => contentNotice.STORED_CONTENT_NOTICE,
  ...agentIdentity, ...attachments, ...contentNotice, ...memberProfile, ...merge, ...search, ...shortIds,
  ...taskLinks, ...taskNotes, ...taskPeople, ...taskRules, ...taskState, ...templates,
};

// `keep` also returns the arguments, because many rules change the goal they are given.
// Only values that JSON can hold cross over: a rule that returns a Map needs its own wrapper.
export function call(name: string, args: string, keep: boolean): string {
  const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
  if (typeof rule !== 'function') throw new Error(`Goaal has no rule named ${name}.`);
  const values = JSON.parse(args) as unknown[];
  const value: unknown = rule(...values);
  return JSON.stringify(keep ? [value === undefined ? null : value, values] : value) ?? 'null';
}

(globalThis as { goaalCall?: typeof call }).goaalCall = call;
