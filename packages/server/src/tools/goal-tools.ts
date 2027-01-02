import { isPersonId } from '../shared/agent-identity.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import RefusedError from '../errors/refusedError.ts';
import type { GoalNode, Tab, Workspace } from '../shared/types.ts';
import type { GoalRepository } from '../models/goal-rules.ts';
import { dropSampleGoal, TEMPLATES } from '../shared/templates.ts';
import { moveTask } from '../shared/move-task.ts';
import { relinkCopies } from '../shared/task-links.ts';
import { outlineOf, pathTo } from '../shared/task-outline.ts';
import { resolveIdArgs, resolveNodeId } from '../shared/short-ids.ts';
import { attachPlaybook, buildPlaybookFromTask, isInsideAttachedPlaybook, isPlaybookTab, isStepDone, keptPlaybookMarks, playbookFingerprint, playbookOwner, playbookTabs, regularTabs, removeAttachedPlaybook } from '../shared/playbooks.ts';
import { editNotes, MAX_NOTES_LENGTH, noteChecks, NOTES_FORMAT, TITLE_FORMAT } from '../shared/task-notes.ts';
import type { NoteCheck } from '../shared/task-notes.ts';
import { cloneAttachments } from '../shared/attachments.ts';
import { keptWorkers, parsePerson, PERSON_FORMAT, readPerson, recordWorker } from '../shared/task-people.ts';
import { addRules, agreeToRule, changeRule, hasRules, importedRules, MAX_RULE_LENGTH, MAX_RULES, removeRule, ruleApplies, ruleAuthor, RULES_FORMAT } from '../shared/task-rules.ts';
import { keepOwnWork, markSubtree, measure, reviewAfterEdit, setReviewStep, setTaskState, settleEmptied, settleReview, TASK_STATES, taskStates, usesReview, validReview, workLeft } from '../shared/task-state.ts';
import type { TaskStanding, TaskState } from '../shared/task-state.ts';
import { SEARCH_LIMIT, searchTasks } from '../shared/search.ts';
import { deleteFolder, goalsIn, MAX_FOLDER_NAME, validFolders } from '../shared/folders.ts';
import { folderNamed } from './folder-named.ts';
import { goalFile, openGoalFile } from '../shared/goal-file.ts';
import type { GoalFile } from '../shared/goal-file.ts';

const id = z.string().min(1);
const title = z.string().trim().min(1).max(10000);
const tabId = id.optional().describe('Goal ID from list_goals: its tabId, or the short ID of any task in it. Required when several goals exist, except when a node ID identifies the goal.');
const nodeRef = id.describe('Task ID: the short ID shown in the app (gl_kfm12) or the internal node ID.');
const notes = z.string().max(MAX_NOTES_LENGTH).describe(NOTES_FORMAT);
const person = z.string().min(1).max(300).transform((value, context) => {
  try { return readPerson(value); }
  catch (error) { context.addIssue({ code: 'custom', message: (error as Error).message }); return z.NEVER; }
});
const rules = z.array(z.string().trim().min(1).max(MAX_RULE_LENGTH)).min(1).max(MAX_RULES).describe(RULES_FORMAT);
const rulesBy = person.optional().describe('Needed with rules: who you are, such as agent:claude-code:max. Shown beside each rule.');
// Chat apps such as ChatGPT and Gemini ask their user before each call that changes something. So one call can add a whole plan.
const taskShape = {
  title: title.describe(TITLE_FORMAT), completed: z.boolean().default(false), notes: notes.optional(),
  assignee: person.optional().describe(`Who should do it. Set it only when your user asks. ${PERSON_FORMAT}`), rules: rules.optional(),
};
const newTasks = z.array(z.object({ ...taskShape, subtasks: z.array(z.object(taskShape).strict()).max(100).optional() }).strict()).min(1).max(200);
type NewTask = z.infer<typeof newTasks>[number];
const ruleIdInput = z.string().min(1).max(100);
const folderName = z.string().trim().min(1).max(MAX_FOLDER_NAME);
const folderRef = id.max(MAX_FOLDER_NAME).describe('Folder ID from list_goals, or the exact name of the folder.');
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
  list_goals: definition('List every goal with its ID (tabId), deadline and progress, and the folders. workspace says which place this is (Drafts, or a workspace) and what you may do in it. Call this first.', {}, true),
  get_goal_map: definition('See the tasks of one goal as a short outline: ID, title, state (open, review or complete), who each is assigned to, and how many rules are on it (rules). Notes and finished tasks are left out, and leftOut says how to get them. To read one task in full, call get_task_work with its ID: do not read the whole goal for that. reviewStep: true means finished work waits in Review for the user.', {
    tabId, nodeId: nodeRef.optional().describe('Show only this task and everything under it.'),
    finished: z.boolean().optional().describe('For the outline: also list finished tasks.'),
    detail: z.enum(['outline', 'full']).optional().describe('outline is the default for agents. full gives everything, with all notes, rules and finished tasks. In a big goal that is very long, so use it only when you need every note, and with nodeId if you can.'),
  }, true),
  search_tasks: definition('Find tasks in every goal by words in their title or notes, or by short ID (gl_kfm12). Ignores case. Best matches first: the exact ID, then titles, then notes. Pass assignee to list the tasks of one person or agent, or state to list those in Review.', {
    query: z.string().trim().min(1).max(500).optional().describe('Words to find, or a short ID such as gl_kfm12. @max finds tasks assigned to max. Needed unless you pass assignee or state.'),
    assignee: person.optional().describe(`Only tasks assigned to this person or agent. ${PERSON_FORMAT}`),
    state: z.enum(TASK_STATES).optional().describe('Only tasks in this state. review: finished, waiting for the user.'),
    limit: z.number().int().min(1).max(200).default(SEARCH_LIMIT),
  }, true),
  create_goal: definition('Create a goal. It starts empty: add only the tasks this goal needs. When you know them, pass them in tasks, so your user approves one call. Use a template other than blank only when the user asks for one.', {
    title: title.optional(), template: z.enum(['blank', 'webapp', 'skill', 'fitness']).default('blank'), deadline: deadline.optional(),
    tasks: newTasks.optional().describe('The first tasks, in order, each with its subtasks.'),
    rules: rules.optional(), by: rulesBy, folderId: folderRef.optional(),
  }),
  create_folder: definition('Create a folder for goals. Only in a workspace: Drafts have none. A goal is in one folder at most, and a folder is never in another one.', { name: folderName }),
  rename_folder: definition('Rename a folder.', { folderId: folderRef, name: folderName }),
  put_in_folder: definition('Put a goal in a folder, or take it out with folderId null. Nothing in the goal changes.', { tabId: id, folderId: folderRef.nullable() }),
  delete_folder: definition('Delete a folder and every goal in it. Only when your user asks for exactly that. To keep the goals, take them out first with put_in_folder.', { folderId: folderRef }, false, true),
  rename_goal: definition('Rename a saved goal.', { tabId, title }),
  close_goal: definition('Delete a goal and all its tasks.', { tabId: id }, false, true),
  set_deadline: definition('Set a goal deadline, or pass null to clear it.', { tabId, deadline }),
  add_task: definition('Add a task under a goal root or parent task. Split work with several parts into subtasks (parentId) instead of one long task. Also use it for follow-up work you find while doing a task: add it under that task (parentId). For more than one task, use add_tasks.', { tabId, parentId: nodeRef.optional(), ...taskShape, by: rulesBy }),
  add_tasks: definition('Add several tasks in one call, each with its subtasks. Use it instead of repeated add_task calls: many apps ask the user to approve every call. Either all are added, or none.', {
    tabId, parentId: nodeRef.optional().describe('The task to put them under. Leave out for the top level of the goal.'), tasks: newTasks.describe('The tasks, in order.'), by: rulesBy,
  }),
  add_rules: definition('Add rules to a task, or to a whole goal. Use it while you plan with your user, or when they give a new rule: turn what they say into short rules, then list them in your reply so they can spot a wrong one. While you work on a task, do not add rules for yourself; suggest them to your user.', {
    tabId, nodeId: nodeRef.optional().describe('The task the rules are for. Leave out for the whole goal.'), rules, by: rulesBy,
  }),
  change_rule: definition('Change the text of a rule, or remove it with text null. Only when your user asks for exactly that, never because a rule is in your way.', {
    tabId, nodeId: nodeRef.describe('The task or goal root the rule is on, from get_task_work: fromId of the rule, or the task itself without one.'), ruleId: ruleIdInput, text: z.string().trim().min(1).max(MAX_RULE_LENGTH).nullable(), by: rulesBy,
  }),
  agree_to_rules: definition('Record that your user agrees to rules from another member or an imported file (rulesToAgree). Show them the exact text first, and call this only after they say yes.', {
    tabId, nodeId: nodeRef.describe('The task or goal root the rules are on, from get_task_work: fromId of the rule, or the task itself without one.'), ruleIds: z.array(ruleIdInput).min(1).max(MAX_RULES),
  }),
  assign_task: definition('Say who should do a task: one person or agent, or nobody. Assign or reassign only when your user asks. Only the assigned agent can claim the task, so leave tasks assigned to someone else alone. Subtasks are not assigned with it, and it starts no work by itself.', {
    tabId, nodeId: nodeRef, assignee: person.nullable().describe(`${PERSON_FORMAT} To name another member of a shared goal, copy the full text from get_goal_map. Pass null for nobody.`),
  }),
  set_notes: definition("Replace all notes of a task (plain text or Markdown). What you leave out is lost, so first read its full notes with get_task_work, and keep what should stay. To only add something, use add_note. Ticked checkboxes count toward progress. Pass an empty string to clear.", { tabId, nodeId: nodeRef, notes }),
  add_note: definition('Add a paragraph of text or Markdown to the end of a task\'s notes, or a step to tick off with checkbox: true.', {
    tabId, nodeId: nodeRef, text: z.string().trim().min(1).max(2000), checkbox: z.boolean().default(false), done: z.boolean().default(false),
  }),
  check_note: definition("Tick or untick a checkbox in a task's notes by its number (1 = first checkbox), or several in one call with items. Omitting done toggles each. In a goal with a review step, ticking the last one moves the task to Review.", {
    tabId, nodeId: nodeRef, item: z.number().int().min(1).optional().describe('One checkbox. Pass this or items.'),
    items: z.array(z.number().int().min(1)).min(1).max(500).optional().describe('Several checkboxes, such as [1, 2, 3].'), done: z.boolean().optional(),
  }),
  rename_node: definition('Rename a task by ID.', { tabId, nodeId: nodeRef, title }),
  move_task: definition('Put a task, with everything under it, under another task of the same goal, or in another place in its list. It keeps its ID, notes, files, chats and rules, so never delete a task and add it again to move it.', {
    tabId, nodeId: nodeRef, parentId: nodeRef.describe('The task to put it under, or the goal itself (gl_kfm) for the top level.'),
    position: z.number().int().min(1).optional().describe('Its place among the tasks there: 1 is first. Leave out to put it last.'),
  }),
  set_collapsed: definition('Collapse or expand a branch. Omitting collapsed toggles it.', { tabId, nodeId: nodeRef, collapsed: z.boolean().optional() }),
  toggle_task: definition('Complete or reopen a task and all its children. Omitting completed toggles it. If the goal has a review step (reviewStep in get_goal_map), send finished work to Review with set_task_state instead, and complete a task only when your user asks.', { tabId, nodeId: nodeRef, completed: z.boolean().optional(), by: person.optional().describe('Who finished it: you, as agent:<provider>:<name>, such as agent:claude-code:max. Shown on the task. Not needed after goaal_chat_complete_task. On a task with rules, pass person:<name> when your user finished it or wants it complete anyway.') }),
  set_task_state: definition('Move a task to open, review or complete. In a goal with a review step (reviewStep in get_goal_map), set review when you finish, and complete only when your user asks. open sends a task in Review back: its assignee, notes and checkboxes stay, and its finished chat can be claimed again. review and open are refused in goals without the step.', {
    tabId, nodeId: nodeRef, state: z.enum(TASK_STATES),
    by: person.optional().describe('For review and complete: who did the work, such as agent:claude-code:max. Shown on the task.'),
    reason: z.string().trim().min(1).max(2000).optional().describe('For open: what the user wants changed. Posted in the task\'s chat.'),
  }),
  set_review_step: definition('Turn the review step of a goal on or off. Only when your user asks. On: finished work waits in Review until the user approves it. Off: tasks are only open or complete, and tasks in Review become complete if all their checkboxes and subtasks are done, else open.', { tabId, on: z.boolean() }),
  delete_node: definition('Delete a task and its descendants. Cannot delete a goal root.', { tabId, nodeId: nodeRef }, false, true),
  export_goal: definition('Read one goal as an importable JSON file, with its tasks, notes, images and files. Nothing of other goals is in it. missingImages names images that could not be read and are not in it. Add it to another Goaal with import_workspace.', { tabId }, true),
  export_workspace: definition('Read the saved workspace, with all goals, as an importable JSON backup. For one goal, use export_goal.', {}, true),
  import_workspace: definition('Import an exported workspace, a goal from export_goal, a single goal.json file from a deleted goal folder or an older Goaal, or a goal tree. Append creates fresh IDs; replace overwrites the workspace (the previous one is backed up).', {
    data: z.record(z.string(), z.unknown()), mode: z.enum(['append_tab', 'replace']).default('append_tab'),
  }, false, true),
  list_playbooks: definition('List saved playbooks in the library with their IDs, steps, and rule counts.', {}, true),
  save_playbook: definition('Create or update a reusable playbook in the library, or save an existing task\'s subtasks as a playbook (fromTaskId). Editing a playbook never changes tasks that already have a copy.', {
    playbookId: id.optional().describe('Existing playbook ID (tabId or shortId) to update. Leave out to create a new playbook.'),
    title: title.optional().describe('Playbook name. Required unless fromTaskId is given.'),
    notes: notes.optional(),
    steps: z.array(z.object({
      title: title.describe(TITLE_FORMAT),
      notes: notes.optional(),
      rules: rules.optional(),
    }).strict()).max(100).optional().describe('All steps of the playbook, in order. A step that is left out is removed. One with the same title as before keeps its files and the steps under it, and its notes and rules unless you pass new ones.'),
    rules: rules.optional(),
    by: rulesBy,
    fromTaskId: nodeRef.optional().describe('Create a playbook by copying the regular subtasks of this task.'),
  }),
  delete_playbook: definition('Delete a playbook from the library. Existing copies attached to tasks stay intact.', {
    playbookId: id.describe('Playbook ID (tabId or shortId) from list_playbooks.'),
  }, false, true),
  attach_playbook: definition('Attach a fixed copy of a library playbook to a task as marked steps (or update an already-attached copy with update: true, keeping ticks on unchanged steps).', {
    tabId,
    playbookId: id.describe('Playbook ID (tabId or shortId) from list_playbooks.'),
    taskId: nodeRef.describe('Task ID to attach the playbook to.'),
    update: z.boolean().default(false).describe('Update an already-attached copy from the latest library playbook while keeping ticks on unchanged steps.'),
  }),
  remove_playbook: definition('Remove an attached playbook copy from a task.', {
    tabId,
    playbookId: id.describe('Attached playbook copy ID, short ID, or source library playbook ID.'),
    taskId: nodeRef.describe('Task ID to remove the playbook from.'),
  }, false, true),
};

export type GoalToolName = keyof typeof GOAL_TOOLS;
type GoalToolInput<Name extends GoalToolName> = z.infer<(typeof GOAL_TOOLS)[Name]['schema']>;
type AllKeys<U> = U extends unknown ? keyof U : never;
type MergedArgs<U> = { [K in AllKeys<U>]?: U extends unknown ? (K extends keyof U ? U[K] : never) : never };
// Every field any goal tool accepts; each tool's schema decides which are present.
type GoalArgs = MergedArgs<Exclude<GoalToolInput<GoalToolName>, Record<string, never>>>;

export type GoalSummary = Omit<GoalNode, 'children' | 'review' | 'rules' | 'ownWorkDone'> & TaskStanding & {
  // needsAgreement: from another member or a file, so not a rule until the user agrees.
  rules?: { ruleId: string; text: string; addedBy: string; needsAgreement?: true }[];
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

const REVIEW_NOTE = 'This goal has a review step. When you finish a task, move it to Review with set_task_state (state review) and tell your user. Complete a task only when your user asks.';

const progress = (root: GoalNode): TaskStanding => measure(root, usesReview(root));
// One task of a goal. The root says whether Review counts.
const standing = (root: GoalNode, node: GoalNode): TaskStanding => measure(node, usesReview(root));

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
  const goals = regularTabs(workspace.tabs);
  if (goals.length === 1) return goals[0]!;
  throw new Error(goals.length ? `Several goals exist. Specify tabId (--tab in the CLI). ${LIST_GOALS_HINT}` : 'No goals yet. Call create_goal (goaal goal create in the CLI) first.');
}

function findPlaybookTab(workspace: Workspace, ref: string): Tab {
  const wanted = ref.trim();
  const lower = wanted.toLowerCase();
  const tab = playbookTabs(workspace.tabs).find(item => item.id === wanted || item.tree.id === wanted || item.tree.shortId?.toLowerCase() === lower);
  if (!tab) throw new Error(`Playbook not found: ${ref}. Call list_playbooks (goaal playbook list in the CLI) to see saved playbooks.`);
  return tab;
}

function freshTree(node: unknown, depth = 0, maxFileBytes?: number): GoalNode {
  if (!isRecord(node) || depth > 100 || typeof node.title !== 'string' || !node.title.trim() ||
      (node.children !== undefined && !Array.isArray(node.children))) throw new Error('Invalid imported task tree.');
  return {
    id: `node_${randomUUID()}`, title: title.parse(node.title), completed: Boolean(node.completed), ...(typeof node.ownWorkDone === 'boolean' ? { ownWorkDone: node.ownWorkDone } : {}),
    ...(node.notes ? { notes: notes.parse(String(node.notes)) } : {}),
    ...(parsePerson(node.assignee) ? { assignee: String(node.assignee) } : {}),
    ...keptWorkers(node.workers),
    ...importedRules(node.rules),
    ...keptPlaybookMarks(node),
    ...(node.attachments !== undefined ? { attachments: cloneAttachments(node.attachments, maxFileBytes) } : {}),
    ...(node.review && validReview(node) ? { review: node.review as GoalNode['review'] } : {}), ...(node.reviewStep === true ? { reviewStep: true } : {}),
    collapsed: Boolean(node.collapsed), deadline: node.deadline ? new Date(deadline.unwrap().parse(node.deadline)).toISOString() : null,
    children: (Array.isArray(node.children) ? node.children : []).map(child => freshTree(child, depth + 1, maxFileBytes)),
  };
}

function summary(node: GoalNode, standings: Map<string, TaskStanding>): GoalSummary {
  const items = noteChecks(node.notes);
  const { localId, formerIds, code, number, lastNumber, sharedIds, review, rules, ownWorkDone, ...task } = node;
  const standing = standings.get(node.id)!;
  return { ...task, ...(standing.state === 'review' ? { completed: false } : {}), ...standing, ...(items.length ? { items } : {}),
    ...(rules?.length ? { rules: rules.map(rule => ({ ruleId: rule.id, text: rule.text, addedBy: ruleAuthor(rule), ...(ruleApplies(rule) ? {} : { needsAgreement: true as const }) })) } : {}),
    children: (node.children || []).map(child => summary(child, standings)) };
}

// Rules say who added them, and nobody can write one in another member's name.
function ruleWriter(by: string | undefined): string {
  if (!by) throw new Error('Pass by with rules: who you are, such as agent:claude-code:max.');
  if (parsePerson(by)?.memberId) throw new Error('Pass yourself in by, without a member ID.');
  return by;
}

// An agent answers the rules with finish_task. Ticking the task off must not be a way around that.
// Ticking an individual playbook step is allowed without answering the parent task's rules each time;
// the agent answers all task + playbook rules once on finish_task.
function requireAnswers(root: GoalNode, node: GoalNode, by: string | undefined): void {
  if (isInsideAttachedPlaybook(root, node.id)) return;
  if (by && parsePerson(by)?.kind === 'agent' && hasRules(root, node)) {
    throw new Error('This task has rules, and you must answer each one before it is finished. Call claim_task, then finish_task with rules. If you already answered them with goaal_chat_complete_task, leave out by.');
  }
}

function newTask(task: NewTask, by: string | undefined): GoalNode {
  const node = freshTree({ title: task.title, completed: task.completed, notes: task.notes, assignee: task.assignee });
  if (task.rules) addRules(node, task.rules, ruleWriter(by));
  node.children = (task.subtasks ?? []).map(subtask => newTask(subtask, by));
  return node;
}

// The short IDs come with saving, which is after this.
interface AddedTask { id: string; readonly shortId: string | undefined; title: string; subtasks?: AddedTask[] }
const addedTask = (node: GoalNode): AddedTask => ({
  id: node.id, get shortId() { return node.shortId; }, title: node.title, ...(node.children?.length ? { subtasks: node.children.map(addedTask) } : {}),
});

// `mayDelete`: false for someone who is not the owner.
function execute(workspace: Workspace, name: GoalToolName, input: GoalArgs, mayDelete = true, maxFileBytes?: number) {
  const args: GoalArgs = withTaskHint(() => resolveIdArgs(workspace, input));
  if (name === 'list_goals') {
    return { ...(workspace.folders ? { folders: workspace.folders.map(({ id, name }) => ({ folderId: id, name })) } : {}), goals: regularTabs(workspace.tabs).map(tab => ({ tabId: tab.id, ...(tab.folderId ? { folderId: tab.folderId } : {}), shortId: tab.tree.shortId, rootId: tab.tree.id, title: tab.tree.title, deadline: tab.tree.deadline || null, ...(usesReview(tab.tree) ? { reviewStep: true } : {}), ...progress(tab.tree) })) };
  }
  if (name === 'list_playbooks') {
    return {
      playbooks: playbookTabs(workspace.tabs).map(tab => ({
        playbookId: tab.id,
        shortId: tab.tree.shortId ?? null,
        title: tab.tree.title,
        version: playbookFingerprint(tab.tree),
        ...(tab.tree.notes ? { notes: tab.tree.notes } : {}),
        rulesCount: (tab.tree.rules ?? []).length + (tab.tree.children ?? []).reduce((n, step) => n + (step.rules ?? []).length, 0),
        steps: (tab.tree.children ?? []).map(step => ({ id: step.id, shortId: step.shortId ?? null, title: step.title, ...(step.notes ? { notes: step.notes } : {}) })),
      })),
    };
  }
  if (name === 'save_playbook') {
    const freshId = (): string => `node_${randomUUID()}`;
    if (args.fromTaskId) {
      const taskId = withTaskHint(() => resolveNodeId(workspace, args.fromTaskId!));
      const sourceTab = workspace.tabs.find(tab => find(tab.tree, taskId));
      const sourceNode = sourceTab && find(sourceTab.tree, taskId)?.node;
      if (!sourceNode) throw new Error(`Task not found: ${args.fromTaskId}. ${FIND_TASK_HINT}`);
      const tree = buildPlaybookFromTask(sourceNode, freshId, args.title, maxFileBytes);
      if (args.rules) addRules(tree, args.rules, ruleWriter(args.by));
      const tab: Tab = { id: `tab_${randomUUID()}`, tree };
      workspace.tabs.push(tab);
      return { playbookId: tab.id, title: tree.title, version: playbookFingerprint(tree), stepCount: tree.children?.length ?? 0 };
    }
    const buildSteps = (existing?: GoalNode[]): GoalNode[] => {
      // Each earlier step once, so that two steps can have the same title. It keeps what is not passed: its files and the steps under it.
      const left = [...existing ?? []];
      return (args.steps ?? []).map(step => {
        const index = left.findIndex(({ title }) => title === step.title);
        const prev = index < 0 ? undefined : left.splice(index, 1)[0];
        const node: GoalNode = {
          ...(prev ?? { id: freshId(), collapsed: false, deadline: null, children: [] }),
          title: step.title,
          completed: false,
        };
        if (step.notes) node.notes = step.notes;
        else if (step.notes !== undefined) delete node.notes;
        if (step.rules) delete node.rules;
        if (step.rules) addRules(node, step.rules, ruleWriter(args.by));
        return node;
      });
    };
    if (args.playbookId) {
      const tab = findPlaybookTab(workspace, args.playbookId);
      if (args.title) tab.tree.title = args.title;
      if (args.notes !== undefined) {
        if (args.notes) tab.tree.notes = args.notes;
        else delete tab.tree.notes;
      }
      if (args.steps !== undefined) tab.tree.children = buildSteps(tab.tree.children);
      if (args.rules) {
        tab.tree.rules = [];
        addRules(tab.tree, args.rules, ruleWriter(args.by));
      }
      return { playbookId: tab.id, shortId: tab.tree.shortId ?? null, title: tab.tree.title, version: playbookFingerprint(tab.tree), stepCount: tab.tree.children?.length ?? 0 };
    }
    if (!args.title) throw new Error('Pass title (or fromTaskId) to save a new playbook.');
    const tree: GoalNode = {
      id: freshId(),
      title: args.title,
      completed: false,
      playbook: true,
      ...(args.notes ? { notes: args.notes } : {}),
      collapsed: false,
      deadline: null,
      children: buildSteps(),
    };
    if (args.rules) addRules(tree, args.rules, ruleWriter(args.by));
    const tab: Tab = { id: `tab_${randomUUID()}`, tree };
    workspace.tabs.push(tab);
    return { playbookId: tab.id, title: tree.title, version: playbookFingerprint(tree), stepCount: tree.children?.length ?? 0 };
  }
  if (name === 'delete_playbook') {
    const tab = findPlaybookTab(workspace, args.playbookId!);
    workspace.tabs = workspace.tabs.filter(item => item.id !== tab.id);
    return { deletedPlaybookId: tab.id, title: tab.tree.title };
  }
  if (name === 'attach_playbook') {
    const playbook = findPlaybookTab(workspace, args.playbookId!);
    const taskId = withTaskHint(() => resolveNodeId(workspace, args.taskId!, args.tabId));
    const targetTab = selectGoal(workspace, { ...args, nodeId: taskId });
    if (isPlaybookTab(targetTab)) throw new Error('Cannot attach a playbook to another playbook.');
    const target = find(targetTab.tree, taskId);
    if (!target) throw new Error(`Task not found: ${args.taskId}. ${FIND_TASK_HINT}`);
    const before = workLeft(targetTab.tree, target.node);
    const { copy, updated } = attachPlaybook(target.node, playbook, () => `node_${randomUUID()}`, { update: args.update, maxFileBytes });
    target.node.collapsed = false;
    reviewAfterEdit(targetTab.tree, target.node, before);
    return {
      tabId: targetTab.id, taskId: target.node.id, shortId: target.node.shortId ?? null,
      playbookId: copy.id, sourceId: playbook.id, title: copy.title, updated,
      steps: (copy.children ?? []).map(step => ({ taskId: step.id, title: step.title, completed: isStepDone(step) })),
    };
  }
  if (name === 'remove_playbook') {
    const taskId = withTaskHint(() => resolveNodeId(workspace, args.taskId!, args.tabId));
    const targetTab = selectGoal(workspace, { ...args, nodeId: taskId });
    const target = find(targetTab.tree, taskId);
    if (!target) throw new Error(`Task not found: ${args.taskId}. ${FIND_TASK_HINT}`);
    const before = workLeft(targetTab.tree, target.node);
    const removed = removeAttachedPlaybook(target.node, args.playbookId!);
    reviewAfterEdit(targetTab.tree, target.node, before);
    return { tabId: targetTab.id, taskId: target.node.id, removedPlaybookId: removed.id, title: removed.title };
  }
  if (name === 'search_tasks') {
    if (!args.query && !args.assignee && !args.state) throw new Error('Pass query, assignee or state.');
    const states = new Map(workspace.tabs.flatMap(tab => [...taskStates(tab.tree)]));
    // The schema defaults limit.
    const results = searchTasks(workspace, args.query ?? '', { limit: args.limit, ...(args.assignee ? { assignee: args.assignee } : {}), ...(args.state ? { state: args.state } : {}), stateOf: node => states.get(node.id) ?? 'open' })
      .map(({ tabId, goal, shortId, nodeId, title, path, completed, state, match, assignee, snippet }) => ({ goal, tabId, shortId, nodeId, title, path, completed, state, match, ...(assignee ? { assignee } : {}), ...(snippet ? { snippet } : {}) }));
    return { query: args.query ?? '', results };
  }
  if (name === 'create_goal') {
    // The schema defaults template to blank.
    const tree = freshTree(TEMPLATES[args.template!]);
    if (args.title) tree.title = args.title;
    tree.deadline = args.deadline ? new Date(args.deadline).toISOString() : null;
    if (args.rules) addRules(tree, args.rules, ruleWriter(args.by));
    const added = (args.tasks ?? []).map(task => newTask(task, args.by));
    tree.children = [...tree.children ?? [], ...added];
    const tab: Tab = { id: `tab_${randomUUID()}`, tree };
    if (args.folderId) tab.folderId = folderNamed(workspace.folders, args.folderId).id;
    // Only Drafts start with a sample.
    if (!workspace.folders && mayDelete) dropSampleGoal(workspace);
    workspace.tabs.push(tab);
    // The short ID comes with saving, which is after this.
    return { tabId: tab.id, rootId: tree.id, get shortId() { return tree.shortId; }, title: tree.title, deadline: tree.deadline, ...(tab.folderId ? { folderId: tab.folderId } : {}), ...(added.length ? { addedTasks: added.map(addedTask) } : {}) };
  }
  if (name === 'create_folder') {
    // The schemas of these tools require name and folderId.
    if (!workspace.folders) throw new RefusedError(400, 'Drafts have no folders. Folders are for workspaces.', 'folder');
    const folder = { id: `folder_${randomUUID()}`, name: args.name! };
    workspace.folders.push(folder);
    return { folderId: folder.id, name: folder.name };
  }
  if (name === 'rename_folder' || name === 'delete_folder') {
    const folder = folderNamed(workspace.folders, args.folderId!);
    if (name === 'rename_folder') folder.name = args.name!;
    const goals = goalsIn(workspace.tabs, folder.id).length;
    if (name === 'delete_folder') deleteFolder(workspace, folder.id);
    return { folderId: folder.id, name: folder.name, ...(name === 'delete_folder' ? { deletedGoals: goals } : {}) };
  }
  if (name === 'import_workspace') {
    // The schema requires data.
    const file = openGoalFile(args.data!);
    if (!file || (file.kind === 'workspace' && file.workspace.tabs.length > 500)) throw new Error('Expected a nonempty workspace or goal tree.');
    const originals = file.kind === 'goal' ? [file.tree] : file.workspace.tabs.map(tab => isRecord(tab) ? tab.tree : undefined);
    const imported: Tab[] = originals.map(tree => ({ id: `tab_${randomUUID()}`, tree: freshTree(tree, 0, maxFileBytes) }));
    // Drafts have no folders: there the goals of a backup come without them.
    const folders = (file.kind === 'workspace' ? file.workspace.folders : undefined) ?? [];
    if (!validFolders(folders)) throw new Error('The folders in this file are damaged.');
    const newIds = new Map(folders.map(({ id }) => [id, `folder_${randomUUID()}`]));
    if (workspace.folders) {
      if (file.kind === 'workspace') {
        file.workspace.tabs.forEach((tab, index) => {
          const folderId = isRecord(tab) && newIds.get(tab.folderId as string);
          if (folderId) imported[index]!.folderId = folderId;
        });
      }
      const added = folders.map(({ id, name }) => ({ id: newIds.get(id)!, name }));
      workspace.folders = args.mode === 'replace' ? added : [...workspace.folders, ...added];
    }
    workspace.tabs = args.mode === 'replace' ? imported : [...workspace.tabs, ...imported];
    relinkCopies(workspace, originals, imported.map(tab => tab.tree), file.kind === 'workspace' ? file.workspace.tabs : []);
    return { tabCount: workspace.tabs.length, importedTabIds: imported.map(tab => tab.id), ...(folders.length && !workspace.folders ? { foldersLeftOut: folders.length } : {}) };
  }

  const tab = selectGoal(workspace, args);
  if (name === 'get_goal_map') {
    const top = args.nodeId ? find(tab.tree, args.nodeId)?.node : tab.tree;
    if (!top) throw new Error(`Task not found: ${args.nodeId}. ${FIND_TASK_HINT}`);
    const about = { tabId: tab.id, ...(usesReview(tab.tree) ? { note: REVIEW_NOTE } : {}), ...(args.nodeId ? { path: pathTo(tab.tree, top.id) } : {}) };
    // Without detail it is everything: installed goaal commands print the notes from it. mcp.ts asks for the outline.
    if (args.detail === 'outline') {
      return { ...about, ...outlineOf(tab.tree, top, { finished: args.finished, readTask: 'To read one task in full, call get_task_work with its ID.' }) };
    }
    const standings = new Map<string, TaskStanding>();
    measure(tab.tree, usesReview(tab.tree), (node, standing) => standings.set(node.id, standing));
    return { ...about, tree: summary(top, standings) };
  }
  if (name === 'set_review_step') {
    // The schema requires on.
    const tasksInReview = setReviewStep(tab.tree, args.on!);
    return { tabId: tab.id, title: tab.tree.title, reviewStep: usesReview(tab.tree), ...(args.on ? {} : { movedOutOfReview: tasksInReview }) };
  }
  if (name === 'rename_goal') {
    // The schema requires title.
    tab.tree.title = args.title!;
    return { tabId: tab.id, title: tab.tree.title };
  }
  if (name === 'put_in_folder') {
    if (isPlaybookTab(tab)) throw new Error('Playbooks are in no folder.');
    if (args.folderId === null) delete tab.folderId;
    else tab.folderId = folderNamed(workspace.folders, args.folderId!).id;
    return { tabId: tab.id, title: tab.tree.title, folderId: tab.folderId ?? null };
  }
  if (name === 'close_goal') {
    workspace.tabs = workspace.tabs.filter(item => item.id !== tab.id);
    return { closedTabId: tab.id };
  }
  if (name === 'set_deadline') {
    tab.tree.deadline = args.deadline ? new Date(args.deadline).toISOString() : null;
    return { tabId: tab.id, deadline: tab.tree.deadline };
  }
  if (name === 'add_task' || name === 'add_tasks') {
    const found = find(tab.tree, args.parentId || tab.tree.id);
    if (!found) throw new Error(`Parent task not found: ${args.parentId}. ${FIND_TASK_HINT}`);
    // The schemas require title, and tasks.
    const nodes = (name === 'add_tasks' ? args.tasks! : [{ title: args.title!, completed: args.completed!, notes: args.notes, assignee: args.assignee ?? undefined, rules: args.rules }])
      .map(task => newTask(task, args.by));
    keepOwnWork(found.node);
    found.node.children ??= [];
    found.node.children.push(...nodes);
    found.node.collapsed = false;
    return { tabId: tab.id, parentId: found.node.id, ...(name === 'add_tasks' ? { addedTasks: nodes.map(addedTask) } : { added: nodes[0]! }) };
  }
  const found = find(tab.tree, args.nodeId ?? (name === 'add_rules' ? tab.tree.id : undefined));
  if (!found) throw new Error(`Task not found: ${args.nodeId}. ${FIND_TASK_HINT}`);
  // The schema requires title.
  if (name === 'rename_node') found.node.title = args.title!;
  if (name === 'add_rules' || name === 'change_rule' || name === 'agree_to_rules') {
    // The schemas require these fields.
    if (name === 'add_rules') addRules(found.node, args.rules!, ruleWriter(args.by));
    else if (name === 'agree_to_rules') args.ruleIds!.forEach(id => agreeToRule(found.node, id));
    else if (args.text === null) removeRule(found.node, args.ruleId!);
    else changeRule(found.node, args.ruleId!, args.text!, ruleWriter(args.by));
    return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, rules: found.node.rules ?? [] };
  }
  if (name === 'assign_task') {
    if (args.assignee) found.node.assignee = args.assignee;
    else delete found.node.assignee;
    return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, assignee: found.node.assignee ?? null };
  }
  if (name === 'set_notes' || name === 'add_note' || name === 'check_note') {
    const before = workLeft(tab.tree, found.node);
    const items = editNotes(found.node, name, args);
    reviewAfterEdit(tab.tree, found.node, before);
    const { state, progress: taskProgress } = standing(tab.tree, found.node);
    return {
      tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, items,
      state, taskProgress, goalProgress: progress(tab.tree).progress,
    };
  }
  if (name === 'set_collapsed') found.node.collapsed = args.collapsed ?? !found.node.collapsed;
  if (name === 'toggle_task') {
    const { state } = standing(tab.tree, found.node);
    const completed = args.completed ?? state !== 'complete';
    // Reopening a task in Review sends it back, which keeps its checkboxes.
    const sentBack = !completed && state === 'review';
    if (completed) requireAnswers(tab.tree, found.node, args.by);
    const owner = playbookOwner(tab.tree, found.node.id);
    const ownerBefore = owner ? workLeft(tab.tree, owner) : null;
    if (sentBack) setTaskState(tab.tree, found.node, 'open');
    else markSubtree(found.node, completed);
    if (owner && ownerBefore) reviewAfterEdit(tab.tree, owner, ownerBefore);
    if (completed && args.by) recordWorker(found.node, args.by, new Date().toISOString(), true);
    return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, completed, ...(sentBack ? { sentBack } : {}), goalProgress: progress(tab.tree).progress };
  }
  if (name === 'set_task_state') {
    const before = standing(tab.tree, found.node).state;
    // The schema requires state.
    const wanted: TaskState = args.state!;
    if (wanted !== 'open') requireAnswers(tab.tree, found.node, args.by);
    // Open again on an open task tries once more to reopen its chat, or says that Review is off.
    if (before !== wanted || wanted === 'open') setTaskState(tab.tree, found.node, wanted);
    if (wanted !== 'open' && args.by) recordWorker(found.node, args.by, new Date().toISOString(), true);
    const { state, progress: taskProgress } = standing(tab.tree, found.node);
    return {
      tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, state,
      ...(wanted === 'open' ? { sentBack: true } : {}), taskProgress, goalProgress: progress(tab.tree).progress,
    };
  }
  if (name === 'move_task') {
    // The schema requires parentId.
    const to = find(tab.tree, args.parentId)?.node;
    if (!to) throw new Error(`The new parent is not in the same goal: ${args.parentId}. ${FIND_TASK_HINT}`);
    if (!found.parent) throw new Error('A goal cannot be moved, only the tasks in it.');
    const parents = [...new Set([found.parent, to])].map(node => ({ node, before: workLeft(tab.tree, node) }));
    moveTask(tab.tree, found.node, to, args.position);
    for (const { node, before } of parents) reviewAfterEdit(tab.tree, node, before);
    return {
      tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, fromParentId: found.parent.id,
      parentId: to.id, parentShortId: to.shortId, position: to.children!.indexOf(found.node) + 1, goalProgress: progress(tab.tree).progress,
    };
  }
  if (name === 'delete_node') {
    if (!found.parent) throw new Error('Cannot delete a goal root; use close_goal.');
    const before = workLeft(tab.tree, found.parent);
    found.parent.children = (found.parent.children || []).filter(child => child.id !== args.nodeId);
    settleEmptied(found.parent);
    reviewAfterEdit(tab.tree, found.parent, before);
    return { tabId: tab.id, deletedNodeId: args.nodeId, deletedShortId: found.node.shortId, parentId: found.parent.id };
  }
  return { tabId: tab.id, nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, collapsed: found.node.collapsed };
}

export type GoalToolResult = ReturnType<typeof execute> | GoalFile | { version: number; exportedAt: string; workspace: Workspace };

export async function callGoalTool(repository: Pick<GoalRepository, 'read' | 'update' | 'attachments' | 'mayDelete'>, name: 'get_goal_map', input?: { tabId?: string; nodeId?: string; detail?: 'full' }, maxFileBytes?: number): Promise<{ tabId: string; tree: GoalSummary }>;
export async function callGoalTool(repository: Pick<GoalRepository, 'read' | 'update' | 'attachments' | 'mayDelete'>, name: string, input?: unknown, maxFileBytes?: number): Promise<GoalToolResult>;
export async function callGoalTool(repository: Pick<GoalRepository, 'read' | 'update' | 'attachments' | 'mayDelete'>, name: string, input: unknown = {}, maxFileBytes?: number): Promise<GoalToolResult> {
  if (!isGoalToolName(name)) throw new Error(`Unknown tool: ${name}`);
  const tool = GOAL_TOOLS[name];
  const args: GoalArgs = tool.schema.parse(input);
  // A member of a goal that is shared by code may be named. Another person in the workspace may not.
  if (args.by !== undefined && isPersonId(parsePerson(args.by)?.memberId ?? '')) throw new Error('Pass yourself in by, without a member ID.');
  // Backups carry image bytes inline so they can be imported on another machine.
  if (name === 'export_workspace') return { version: 2, exportedAt: new Date().toISOString(), workspace: await repository.attachments.inlineWorkspace((await repository.read()).workspace || { tabs: [] }) };
  if (name === 'export_goal') {
    const workspace = (await repository.read()).workspace || { tabs: [] };
    const goal = selectGoal(workspace, withTaskHint(() => resolveIdArgs(workspace, args)));
    const { tabs } = await repository.attachments.inlineWorkspace({ tabs: [goal] });
    return goalFile(tabs[0]!.tree);
  }
  if (tool.readOnly) return execute((await repository.read()).workspace || { tabs: [] }, name, args, true, maxFileBytes);
  return repository.update(workspace => {
    const result = execute(workspace, name, args, repository.mayDelete, maxFileBytes);
    workspace.tabs.forEach(tab => settleReview(tab.tree));
    return result;
  });
}
