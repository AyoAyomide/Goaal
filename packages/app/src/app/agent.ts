// The in-app agent bridge: MCP tool definitions and executor, JSON-RPC handler, the CLI
// (`goaal ...` commands), and `window.GoalOrganogramAgent` — same API and output strings as
// the legacy src/main.ts. Also the helpers the Agent Console dialog calls (runCliCommand,
// runMcpJson, runMcpPreset, copyConsoleOutput, presets and the schema preview text).
import { searchTasks } from '../../../server/src/shared/search.ts';
import { moveTask } from '../../../server/src/shared/move-task.ts';
import { relinkCopies } from '../../../server/src/shared/task-links.ts';
import { isShortId, resolveIdArgs, resolveTabId } from '../../../server/src/shared/short-ids.ts';
import { outlineOf, pathTo } from '../../../server/src/shared/task-outline.ts';
import type { OutlineTask, PathStep } from '../../../server/src/shared/task-outline.ts';
import { editNotes, noteChecks, NOTES_FORMAT, TITLE_FORMAT } from '../../../server/src/shared/task-notes.ts';
import { PERSON_FORMAT, personLabel, readPerson, recordWorker } from '../../../server/src/shared/task-people.ts';
import { ruleApplies, ruleAuthor, rulesView } from '../../../server/src/shared/task-rules.ts';
import { keepOwnWork, markSubtree, reviewAfterEdit, setReviewStep, setTaskState, settleEmptied, STATE_LABELS, TASK_STATES, usesReview, workLeft } from '../../../server/src/shared/task-state.ts';
import type { TaskState } from '../../../server/src/shared/task-state.ts';
import type { TaskWorker } from '../../../server/src/shared/types.ts';
import { validateTreeAttachments } from '../../../server/src/shared/attachments.ts';
import { STORED_CONTENT_NOTICE } from '../../../server/src/shared/content-notice.ts';
import { dropSampleGoal, TEMPLATES } from '../../../server/src/shared/templates.ts';
import {
    cloneWithFreshIds, computeProgress, createTabObject, findNodeAndParent, formatCountdown, generateId,
    isGoalTree, normalizeDeadline,
} from './model.ts';
import type { AppNode, AppViewport, AppWorkspace, ImportPayload, NoteCheck } from './model.ts';
import {
    activateTab, canCloseTabs, centerTree, createGoal, getActiveTab, goalTabs, hasGoal, panTo, removeTab, saveWorkspace, sendBack, setZoom,
    showToast, state,
} from './store.ts';
import type { CreateGoalResult } from './store.ts';
import { canEdit, isOwner } from './access.ts';
import { t } from '../i18n/index.ts';

// Errors say what to call next, so an agent can recover on its own.
const LIST_GOALS_HINT = 'Call list_goals to see goal IDs.';
const GOAL_MAP_HINT = 'Call get_goal_map to see task IDs.';
// What works for someone who may only look, and in a place without goals.
const LOOKS = new Set(['search_tasks', 'list_goals', 'get_goal_map', 'switch_goal', 'set_collapsed', 'set_view', 'export_workspace']);
const NEEDS_NO_GOAL = new Set(['search_tasks', 'list_goals', 'create_goal', 'export_workspace', 'import_workspace']);

// Arguments of the in-app MCP tools and CLI commands.
export interface ToolArgs {
    query?: string;
    limit?: number;
    tabId?: string;
    nodeId?: string;
    parentId?: string;
    position?: number;
    title?: string;
    template?: string;
    deadline?: string | null;
    completed?: boolean;
    state?: TaskState;
    on?: boolean;
    collapsed?: boolean;
    notes?: string;
    text?: string;
    checkbox?: boolean;
    done?: boolean;
    assignee?: string | null;
    by?: string;
    item?: number;
    action?: string;
    scale?: number;
    x?: number;
    y?: number;
    data?: ImportPayload;
    mode?: string;
    detail?: string;
    finished?: boolean;
}

interface CountdownSummary {
    remainingMs: number;
    isOverdue: boolean;
    label: string;
}

interface TreeSummary {
    id: string;
    shortId?: string;
    title: string;
    notes?: string;
    // The checkboxes in its notes.
    items?: NoteCheck[];
    assignee?: string;
    workers?: TaskWorker[];
    rules?: { ruleId: string; text: string; addedBy: string }[];
    reviewStep?: boolean;
    state: TaskState;
    completed: boolean;
    progress: number;
    collapsed: boolean;
    deadline: string | null;
    countdown: CountdownSummary | null;
    children: TreeSummary[];
}

interface ListGoalsResult {
    activeTabId?: string;
    goals: {
        tabId: string;
        rootId: string;
        shortId?: string;
        title: string;
        progress: number;
        completedLeaves: number;
        totalLeaves: number;
        deadline: string | null;
        countdown: CountdownSummary | null;
    }[];
}
interface GoalMapResult { tabId: string; path?: PathStep[]; tree: TreeSummary }
interface GoalOutlineResult { tabId: string; path?: PathStep[]; leftOut: string; tree: OutlineTask }
interface SwitchGoalResult { activeTabId: string; title: string }
interface RenameGoalResult { tabId: string; title: string }
interface CloseGoalResult { closedTabId?: string; activeTabId?: string }
interface SetDeadlineResult { tabId: string; title: string; deadline?: string | null; countdown: string | null }
interface AddTaskResult { added: AppNode; parentId: string; tabId: string }
interface AssignTaskResult { nodeId: string; shortId?: string; title: string; assignee: string | null }
interface RenameNodeResult { nodeId: string; title: string }
interface SetCollapsedResult { nodeId: string; collapsed?: boolean }
interface ToggleTaskResult { nodeId: string; completed: boolean; goalProgress: number }
interface TaskStateResult { nodeId: string; shortId?: string; state?: TaskState; goalProgress?: number }
interface ReviewStepResult { tabId: string; title: string; reviewStep: boolean }
interface NotesResult {
    state?: TaskState;
    nodeId: string;
    shortId?: string;
    items: ReturnType<typeof editNotes>;
    taskProgress?: number;
    goalProgress?: number;
}
interface MoveTaskResult { nodeId: string; shortId?: string; title: string; parentId: string; parentShortId?: string; goalProgress?: number }
interface DeleteNodeResult { deletedNodeId?: string; parentId: string }
interface SetViewResult { tabId: string; viewport: AppViewport }
interface ExportResult { version: number; exportedAt: string; workspace: AppWorkspace }
interface ImportResult { tabCount: number; activeTabId?: string }

export interface RpcRequest {
    jsonrpc?: unknown;
    id?: unknown;
    method?: unknown;
    params?: { name?: string; arguments?: ToolArgs };
}

// Until this module loads, window.GoalOrganogramAgent is a stand-in whose methods return a
// Promise of the result (see agent-api.ts). After that they return the result directly.
type MaybeLater<F extends (...args: never[]) => unknown> = (...args: Parameters<F>) => ReturnType<F> | Promise<ReturnType<F>>;

declare global {
    interface Window {
        GoalOrganogramAgent: {
            // Present once this module has loaded.
            tools?: typeof MCP_TOOLS;
            handleMCP: MaybeLater<typeof handleMCPRequest>;
            callTool: MaybeLater<typeof executeMCPTool>;
            execCLI: MaybeLater<typeof execCLICommand>;
        };
    }
}


export const MCP_TOOLS = [
    {
        name: 'list_goals',
        description: 'List all goal tabs in the workspace with IDs, titles, deadlines, countdowns, and completion percentages.',
        inputSchema: { type: 'object', properties: {} }
    },
    {
        name: 'search_tasks',
        description: 'Find tasks in all goals by words or by a private or shared task ID.',
        inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Needed unless you pass assignee.' }, assignee: { type: 'string', description: `Only tasks assigned to this person or agent. ${PERSON_FORMAT}` }, limit: { type: 'integer', minimum: 1, maximum: 200 } }
        }
    },
    {
        name: 'get_goal_map',
        description: 'See the tasks of a goal as a short outline: ID, title, state, who each is assigned to, and how many rules are on it. Notes and finished tasks are left out, and leftOut says how to get them. To read one task in full, pass its ID as nodeId with detail full.',
        inputSchema: {
            type: 'object',
            properties: {
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' },
                nodeId: { type: 'string', description: 'Show only this task and everything under it.' },
                finished: { type: 'boolean', description: 'For the outline: also list finished tasks.' },
                detail: { type: 'string', enum: ['outline', 'full'], description: 'outline is the default for agents. full gives everything, with all notes, rules and finished tasks. In a big goal that is very long, so pass nodeId too if you can.' }
            }
        }
    },
    {
        name: 'create_goal',
        description: 'Create a new goal tab with optional title and deadline (ISO 8601). It starts empty: add only the tasks this goal needs. Use a template other than "blank" only when the user asks for one.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string' },
                template: { type: 'string', enum: ['blank', 'webapp', 'skill', 'fitness'] },
                deadline: { type: 'string', description: 'Optional ISO-8601 deadline timestamp or null.' }
            }
        }
    },
    {
        name: 'switch_goal',
        description: 'Switch the active goal tab by tabId.',
        inputSchema: {
            type: 'object',
            required: ['tabId'],
            properties: {
                tabId: { type: 'string', description: 'Target goal tab ID.' }
            }
        }
    },
    {
        name: 'rename_goal',
        description: 'Rename a goal tab and its root node title.',
        inputSchema: {
            type: 'object',
            required: ['title'],
            properties: {
                title: { type: 'string', description: 'New title for the goal.' },
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' }
            }
        }
    },
    {
        name: 'close_goal',
        description: 'Close a goal tab (at least one goal tab must remain).',
        inputSchema: {
            type: 'object',
            required: ['tabId'],
            properties: {
                tabId: { type: 'string', description: 'Goal tab ID to close.' }
            }
        }
    },
    {
        name: 'set_deadline',
        description: 'Set or clear the deadline timestamp for a goal tab.',
        inputSchema: {
            type: 'object',
            properties: {
                deadline: { type: ['string', 'null'], description: 'ISO-8601 timestamp or null to clear.' },
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' }
            }
        }
    },
    {
        name: 'add_task',
        description: 'Add a milestone or sub-task under a parent node (defaults to active goal root).',
        inputSchema: {
            type: 'object',
            required: ['title'],
            properties: {
                title: { type: 'string', description: TITLE_FORMAT },
                parentId: { type: 'string' },
                completed: { type: 'boolean' },
                assignee: { type: 'string', description: `Who should do it. Set it only when your user asks. ${PERSON_FORMAT}` },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'assign_task',
        description: 'Say who should do a task: one person or agent, or nobody. Assign or reassign only when your user asks. Leave tasks assigned to someone else alone.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'assignee'],
            properties: {
                nodeId: { type: 'string' },
                assignee: { type: ['string', 'null'], description: `Who should do it, or null for nobody. ${PERSON_FORMAT}` },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'rename_node',
        description: 'Rename any node (goal, milestone, or task) by nodeId.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'title'],
            properties: {
                nodeId: { type: 'string' },
                title: { type: 'string' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'move_task',
        description: 'Put a task, with everything under it, under another task of the same goal. Never delete a task and add it again to move it.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'parentId'],
            properties: {
                nodeId: { type: 'string' },
                parentId: { type: 'string', description: 'The task to put it under, or the goal itself for the top level.' },
                position: { type: 'integer', minimum: 1, description: 'Its place among the tasks there: 1 is first. Leave out to put it last.' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_collapsed',
        description: 'Collapse or expand a branch node by nodeId.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                collapsed: { type: 'boolean', description: 'If omitted, toggles current collapsed state.' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'toggle_task',
        description: 'Mark a task or branch completed/incomplete and recalculate progress roll-ups. In a goal with a review step, send finished work to Review with set_task_state instead, and complete a task only when your user asks.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                completed: { type: 'boolean' },
                by: { type: 'string', description: `Who finished it. ${PERSON_FORMAT}` },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_task_state',
        description: 'Move a task to open, review or complete. review needs the review step of the goal; open sends a task in Review back and keeps its checkboxes. Complete a task in such a goal only when your user asks.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'state'],
            properties: {
                nodeId: { type: 'string' },
                state: { type: 'string', enum: [...TASK_STATES] },
                by: { type: 'string', description: `Who did the work. ${PERSON_FORMAT}` },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_review_step',
        description: 'Turn the review step of a goal on or off, so finished work waits for approval. Only when your user asks.',
        inputSchema: {
            type: 'object',
            required: ['on'],
            properties: { on: { type: 'boolean' }, tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' } }
        }
    },
    {
        name: 'set_notes',
        description: `Replace all notes of a task. What you leave out is lost, so first read its full notes: get_goal_map with its ID as nodeId and with detail full. ${NOTES_FORMAT}`,
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'notes'],
            properties: { nodeId: { type: 'string' }, notes: { type: 'string' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'add_note',
        description: 'Add a paragraph of text or Markdown to the end of a task\'s notes, or a step to tick off with checkbox: true.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'text'],
            properties: { nodeId: { type: 'string' }, text: { type: 'string' }, checkbox: { type: 'boolean' }, done: { type: 'boolean' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'check_note',
        description: 'Tick or untick a checkbox in a task\'s notes by its number (1 = first checkbox). Omitting done toggles it.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'item'],
            properties: { nodeId: { type: 'string' }, item: { type: 'number' }, done: { type: 'boolean' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'delete_node',
        description: 'Delete a non-root task or branch from a goal map.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_view',
        description: 'Center/fit the 2D organogram or set zoom scale / pan offset for the active goal.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['center', 'zoom', 'pan'] },
                scale: { type: 'number' },
                x: { type: 'number' },
                y: { type: 'number' }
            }
        }
    },
    {
        name: 'export_workspace',
        description: 'Export the full workspace JSON payload (tabs, trees, deadlines, and viewports).',
        inputSchema: { type: 'object', properties: {} }
    },
    {
        name: 'import_workspace',
        description: 'Import a workspace JSON object or single goal tree object.',
        inputSchema: {
            type: 'object',
            required: ['data'],
            properties: {
                data: { type: 'object' },
                mode: { type: 'string', enum: ['replace', 'append_tab'] }
            }
        }
    }
];

function requireState(value: unknown): void {
    if (value !== undefined && !TASK_STATES.includes(value as TaskState)) throw new Error('State must be open, review or complete.');
}

function serializeTreeSummary(node: AppNode): TreeSummary {
    const countdown = formatCountdown(node.deadline);
    return {
        id: node.id,
        shortId: node.shortId,
        title: node.title,
        ...(node.notes ? { notes: node.notes, items: noteChecks(node.notes) } : {}),
        ...(node.assignee ? { assignee: node.assignee } : {}),
        ...(node.workers?.length ? { workers: node.workers } : {}),
        ...(node.rules?.some(ruleApplies) ? { rules: node.rules.filter(ruleApplies).map(rule => ({ ruleId: rule.id, text: rule.text, addedBy: ruleAuthor(rule) })) } : {}),
        ...(node.reviewStep ? { reviewStep: true } : {}),
        state: node._state ?? 'open',
        completed: Boolean(node.completed),
        progress: node._progress ?? 0,
        collapsed: Boolean(node.collapsed),
        deadline: node.deadline || null,
        countdown: countdown ? {
            remainingMs: countdown.diffMs,
            isOverdue: countdown.isOverdue,
            label: countdown.label
        } : null,
        children: (node.children || []).map(serializeTreeSummary)
    };
}

export function executeMCPTool(toolName: 'search_tasks', input: ToolArgs): { query: string; results: ReturnType<typeof searchTasks> };
export function executeMCPTool(toolName: 'list_goals', input?: ToolArgs): ListGoalsResult;
export function executeMCPTool(toolName: 'get_goal_map', input: ToolArgs & { detail: 'outline' }): GoalOutlineResult;
export function executeMCPTool(toolName: 'get_goal_map', input?: ToolArgs): GoalMapResult;
export function executeMCPTool(toolName: 'create_goal', input?: ToolArgs): CreateGoalResult;
export function executeMCPTool(toolName: 'switch_goal', input?: ToolArgs): SwitchGoalResult;
export function executeMCPTool(toolName: 'rename_goal', input?: ToolArgs): RenameGoalResult;
export function executeMCPTool(toolName: 'close_goal', input?: ToolArgs): CloseGoalResult;
export function executeMCPTool(toolName: 'set_deadline', input?: ToolArgs): SetDeadlineResult;
export function executeMCPTool(toolName: 'add_task', input?: ToolArgs): AddTaskResult;
export function executeMCPTool(toolName: 'assign_task', input?: ToolArgs): AssignTaskResult;
export function executeMCPTool(toolName: 'rename_node', input?: ToolArgs): RenameNodeResult;
export function executeMCPTool(toolName: 'move_task', input?: ToolArgs): MoveTaskResult;
export function executeMCPTool(toolName: 'set_collapsed', input?: ToolArgs): SetCollapsedResult;
export function executeMCPTool(toolName: 'toggle_task', input?: ToolArgs): ToggleTaskResult;
export function executeMCPTool(toolName: 'set_task_state', input?: ToolArgs): TaskStateResult;
export function executeMCPTool(toolName: 'set_review_step', input?: ToolArgs): ReviewStepResult;
export function executeMCPTool(toolName: 'set_notes' | 'add_note' | 'check_note', input?: ToolArgs): NotesResult;
export function executeMCPTool(toolName: 'delete_node', input?: ToolArgs): DeleteNodeResult;
export function executeMCPTool(toolName: 'set_view', input?: ToolArgs): SetViewResult;
export function executeMCPTool(toolName: 'export_workspace', input?: ToolArgs): ExportResult;
export function executeMCPTool(toolName: 'import_workspace', input?: ToolArgs): ImportResult;
export function executeMCPTool(toolName: string | undefined, input?: ToolArgs): unknown;
export function executeMCPTool(toolName: string | undefined, input: ToolArgs = {}): unknown {
    const workspace = state.workspace;
    if (toolName && !canEdit.value && !LOOKS.has(toolName)) throw new Error(`${t('access.look')}.`);
    if (toolName && !hasGoal.value && !NEEDS_NO_GOAL.has(toolName)) throw new Error('There are no goals here yet. Call create_goal to make one.');
    const args: ToolArgs = resolveIdArgs(workspace, input);
    const reference = input.nodeId || input.parentId;
    if (!args.tabId && isShortId(reference)) args.tabId = resolveTabId(workspace, reference);
    switch (toolName) {
        case 'search_tasks': {
            const query = args.query?.trim() ?? '';
            const assignee = args.assignee ? readPerson(args.assignee) : undefined;
            requireState(args.state);
            if (!query && !assignee && !args.state) throw new Error('Enter words or a task ID.');
            const limit = args.limit;
            if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) throw new Error('Limit must be 1 to 200.');
            return { query, results: searchTasks(workspace, query, { limit, assignee, state: args.state, stateOf: node => (node as AppNode)._state ?? 'open' }) };
        }
        case 'list_goals': {
            return {
                activeTabId: workspace.activeTabId,
                goals: goalTabs.value.map((t) => {
                    const stats = computeProgress(t.tree);
                    const cd = formatCountdown(t.tree.deadline);
                    return {
                        tabId: t.id,
                        rootId: t.tree.id,
                        shortId: t.tree.shortId,
                        title: t.tree.title,
                        progress: stats.progress,
                        completedLeaves: stats.completedLeaves,
                        totalLeaves: stats.totalLeaves,
                        deadline: t.tree.deadline || null,
                        countdown: cd ? {
                            remainingMs: cd.diffMs,
                            isOverdue: cd.isOverdue,
                            label: cd.label
                        } : null
                    };
                })
            };
        }
        case 'get_goal_map': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : (args.nodeId && workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId))) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            if (args.detail !== undefined && args.detail !== 'outline' && args.detail !== 'full') throw new Error('detail must be outline or full.');
            computeProgress(tab.tree);
            const top = args.nodeId ? findNodeAndParent(tab.tree, args.nodeId)?.node : tab.tree;
            if (!top) throw new Error(`Task not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            const about = { tabId: tab.id, ...(args.nodeId ? { path: pathTo(tab.tree, top.id) } : {}) };
            // Without detail it is everything, as on the server. handleMCPRequest asks for the outline.
            if (args.detail === 'outline') {
                return { ...about, ...outlineOf(tab.tree, top, { finished: args.finished, readTask: 'To read one task in full, call get_goal_map with its ID as nodeId and with detail full.' }) };
            }
            // One task in full comes with all rules that count for it, also those from above it.
            return { ...about, ...(args.nodeId ? rulesView(tab.tree, top.id) : {}), tree: serializeTreeSummary(top) };
        }
        case 'create_goal': {
            // Only the owner deletes goals.
            if (isOwner.value) dropSampleGoal(workspace);
            return createGoal({ template: args.template, title: args.title, deadline: args.deadline });
        }
        case 'switch_goal': {
            const target = goalTabs.value.some((t) => t.id === args.tabId) ? activateTab(args.tabId) : undefined;
            if (!target) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            return { activeTabId: target.id, title: target.tree.title };
        }
        case 'rename_goal': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const nextTitle = String(args.title || '').trim();
            if (!nextTitle) throw new Error('Goal title cannot be empty');
            tab.tree.title = nextTitle;
            saveWorkspace();
            return { tabId: tab.id, title: tab.tree.title };
        }
        case 'close_goal': {
            if (!canCloseTabs.value) throw new Error(isOwner.value ? 'Cannot close the last remaining goal tab' : 'Only the owner of this workspace can delete goals.');
            const exists = goalTabs.value.some((t) => t.id === args.tabId);
            if (!exists) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            removeTab(args.tabId);
            return { closedTabId: args.tabId, activeTabId: state.workspace.activeTabId };
        }
        case 'set_deadline': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            if (args.deadline !== null && args.deadline !== undefined && args.deadline !== '') {
                const iso = normalizeDeadline(args.deadline);
                if (!iso) throw new Error(`Invalid deadline date: ${args.deadline}`);
                tab.tree.deadline = iso;
            } else {
                tab.tree.deadline = null;
            }
            saveWorkspace();
            const cd = formatCountdown(tab.tree.deadline);
            return {
                tabId: tab.id,
                title: tab.tree.title,
                deadline: tab.tree.deadline,
                countdown: cd ? cd.label : null
            };
        }
        case 'add_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const targetParentId = args.parentId || tab.tree.id;
            const found = findNodeAndParent(tab.tree, targetParentId);
            if (!found) throw new Error(`Parent node not found: ${targetParentId}. ${GOAL_MAP_HINT}`);
            if (!args.title || !String(args.title).trim()) {
                throw new Error('Task title is required');
            }

            found.node.collapsed = false;
            const newTask: AppNode = {
                id: generateId(),
                title: String(args.title).trim(),
                ...(args.assignee ? { assignee: readPerson(args.assignee) } : {}),
                completed: Boolean(args.completed),
                collapsed: false,
                children: []
            };
            keepOwnWork(found.node);
            found.node.children!.push(newTask);
            saveWorkspace();
            return {
                added: newTask,
                parentId: found.node.id,
                tabId: tab.id
            };
        }
        case 'assign_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId)) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            if (args.assignee === undefined) throw new Error('Pass assignee, or null for nobody.');
            if (args.assignee) found.node.assignee = readPerson(args.assignee);
            else delete found.node.assignee;
            saveWorkspace();
            return { nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, assignee: found.node.assignee ?? null };
        }
        case 'rename_node': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            const nextTitle = String(args.title || '').trim();
            if (!nextTitle) throw new Error('Node title cannot be empty');
            found.node.title = nextTitle;
            saveWorkspace();
            return { nodeId: found.node.id, title: found.node.title };
        }
        case 'move_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId)) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            const to = findNodeAndParent(tab.tree, args.parentId)?.node;
            if (!to) throw new Error(`The new parent is not in the same goal: ${args.parentId}. ${GOAL_MAP_HINT}`);
            const { position } = args;
            if (position !== undefined && (!Number.isInteger(position) || position < 1)) throw new Error('Position must be a whole number, 1 or more.');
            const parents = [found.parent, to].filter((node) => node !== null).map((node) => ({ node, before: workLeft(tab.tree, node) }));
            moveTask(tab.tree, found.node, to, position);
            for (const { node, before } of parents) reviewAfterEdit(tab.tree, node, before);
            saveWorkspace();
            return { nodeId: found.node.id, shortId: found.node.shortId, title: found.node.title, parentId: to.id, parentShortId: to.shortId, goalProgress: tab.tree._progress };
        }
        case 'set_collapsed': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            found.node.collapsed = typeof args.collapsed === 'boolean'
                ? args.collapsed
                : !found.node.collapsed;
            saveWorkspace();
            return { nodeId: found.node.id, collapsed: found.node.collapsed };
        }
        case 'toggle_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            computeProgress(tab.tree);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            const nextState = typeof args.completed === 'boolean'
                ? args.completed
                : (found.node._state !== 'complete');
            const by = args.by ? readPerson(args.by) : null;
            if (!nextState && found.node._state === 'review') void sendBack(found.node.id);
            else markSubtree(found.node, nextState);
            if (nextState && by) recordWorker(found.node, by, new Date().toISOString(), true);
            saveWorkspace();
            const rootStats = computeProgress(tab.tree);
            return {
                nodeId: found.node.id,
                completed: nextState,
                goalProgress: rootStats.progress
            };
        }
        case 'set_task_state': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId)) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            if (!args.state) throw new Error('State must be open, review or complete.');
            requireState(args.state);
            const by = args.by ? readPerson(args.by) : null;
            computeProgress(tab.tree);
            if (args.state === 'open' && usesReview(tab.tree)) void sendBack(found.node.id);
            else if (args.state === 'open' || args.state !== found.node._state) setTaskState(tab.tree, found.node, args.state);
            if (args.state !== 'open' && by) recordWorker(found.node, by, new Date().toISOString(), true);
            saveWorkspace();
            return { nodeId: found.node.id, shortId: found.node.shortId, state: found.node._state, goalProgress: tab.tree._progress };
        }
        case 'set_review_step': {
            const tab = args.tabId ? workspace.tabs.find((t) => t.id === args.tabId) : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            if (typeof args.on !== 'boolean') throw new Error('Pass on: true or false.');
            setReviewStep(tab.tree, args.on);
            saveWorkspace();
            return { tabId: tab.id, title: tab.tree.title, reviewStep: usesReview(tab.tree) };
        }
        case 'set_notes':
        case 'add_note':
        case 'check_note': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId)) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            computeProgress(tab.tree);
            const before = workLeft(tab.tree, found.node);
            const items = editNotes(found.node, toolName, args);
            reviewAfterEdit(tab.tree, found.node, before);
            saveWorkspace();
            computeProgress(tab.tree);
            return {
                nodeId: found.node.id,
                shortId: found.node.shortId,
                items,
                state: found.node._state,
                taskProgress: found.node._progress,
                goalProgress: tab.tree._progress
            };
        }
        case 'delete_node': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}. ${LIST_GOALS_HINT}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}. ${GOAL_MAP_HINT}`);
            if (!found.parent) throw new Error('Cannot delete the root goal node; close the tab instead.');
            const before = workLeft(tab.tree, found.parent);
            found.parent.children = found.parent.children!.filter((c) => c.id !== args.nodeId);
            settleEmptied(found.parent);
            reviewAfterEdit(tab.tree, found.parent, before);
            saveWorkspace();
            return { deletedNodeId: args.nodeId, parentId: found.parent.id };
        }
        case 'set_view': {
            const tab = getActiveTab();
            const action = args.action || 'center';
            if (action === 'center') {
                centerTree(true);
            } else if (action === 'zoom') {
                const targetScale = typeof args.scale === 'number' ? args.scale : tab.viewport.scale;
                setZoom(targetScale);
            } else if (action === 'pan') {
                panTo(args.x, args.y);
            }
            return {
                tabId: tab.id,
                viewport: { ...tab.viewport }
            };
        }
        case 'export_workspace': {
            return {
                version: 2,
                exportedAt: new Date().toISOString(),
                workspace
            };
        }
        case 'import_workspace': {
            const payload = args.data;
            if (!payload || typeof payload !== 'object') {
                throw new Error('Import data must be a JSON object');
            }
            const replaces = payload.workspace ? args.mode !== 'append_tab' : args.mode === 'replace';
            if (replaces && !isOwner.value) throw new Error('Only the owner of this workspace can replace its goals. Use the mode append_tab.');
            // Folders stay. A goal from a file is in none of them, unless the file is from this workspace.
            const { folders } = workspace;
            if (payload.workspace && Array.isArray(payload.workspace.tabs) && payload.workspace.tabs.length > 0) {
                payload.workspace.tabs.forEach(tab => validateTreeAttachments(tab.tree));
                if (args.mode === 'append_tab') {
                    const originals = payload.workspace.tabs.map(t => t.tree || TEMPLATES.blank);
                    const copies = originals.map(tree => createTabObject(cloneWithFreshIds(tree), false));
                    workspace.tabs.push(...copies);
                    relinkCopies(workspace, originals, copies.map(tab => tab.tree), payload.workspace.tabs);
                    workspace.activeTabId = copies[copies.length - 1].id;
                } else {
                    state.workspace = { ...payload.workspace, folders };
                }
            } else if (isGoalTree(payload)) {
                const importedTab = createTabObject(cloneWithFreshIds(payload), false);
                if (args.mode === 'replace') {
                    state.workspace = { tabs: [importedTab], activeTabId: importedTab.id, folders };
                } else {
                    workspace.tabs.push(importedTab);
                    workspace.activeTabId = importedTab.id;
                }
                relinkCopies(state.workspace, [payload], [importedTab.tree]);
            } else {
                throw new Error('Unrecognized workspace or goal tree payload');
            }
            saveWorkspace();
            centerTree(true);
            return {
                tabCount: state.workspace.tabs.length,
                activeTabId: state.workspace.activeTabId
            };
        }
        default:
            throw new Error(`Unknown MCP tool: ${toolName}`);
    }
}

export function handleMCPRequest(rpcPayload: RpcRequest | null | undefined) {
    const id = rpcPayload && Object.prototype.hasOwnProperty.call(rpcPayload, 'id') ? rpcPayload.id : null;
    try {
        if (!rpcPayload || rpcPayload.jsonrpc !== '2.0' || typeof rpcPayload.method !== 'string') {
            throw new Error('Invalid JSON-RPC 2.0 request');
        }

        if (rpcPayload.method === 'initialize') {
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion: '2024-11-05',
                    serverInfo: { name: 'goaal-mcp', version: '1.4.0' },
                    capabilities: { tools: {} },
                    instructions: STORED_CONTENT_NOTICE
                }
            };
        }

        if (rpcPayload.method === 'tools/list') {
            return {
                jsonrpc: '2.0',
                id,
                result: { tools: MCP_TOOLS }
            };
        }

        if (rpcPayload.method === 'tools/call') {
            const params: NonNullable<RpcRequest['params']> = rpcPayload.params || {};
            const input = params.arguments || {};
            const data = executeMCPTool(params.name, params.name === 'get_goal_map' ? { ...input, detail: input.detail ?? 'outline' } : input);
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
                    structuredContent: data
                }
            };
        }

        throw new Error(`Unsupported MCP method: ${rpcPayload.method}`);
    } catch (err) {
        return {
            jsonrpc: '2.0',
            id,
            error: {
                code: -32601,
                message: err && (err as Error).message ? (err as Error).message : 'MCP execution error'
            }
        };
    }
}

export function tokenizeCLI(commandLine: string) {
    const tokens: string[] = [];
    const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(commandLine)) !== null) {
        tokens.push(match[1] ?? match[2] ?? match[3]);
    }
    return tokens;
}

export function formatAsciiTree(node: TreeSummary, prefix = '', isLast = true): string {
    const pct = node.progress ?? 0;
    const mark = node.state === 'review' ? '[r]' : pct === 100 ? '[x]' : (pct > 0 ? '[~]' : '[ ]');
    const connector = prefix ? (isLast ? '└─ ' : '├─ ') : '';
    let out = `${prefix}${connector}${mark} ${node.title} (${pct}%) [${node.shortId || node.id}]\n`;
    const children = node.children || [];
    const childPrefix = prefix + (prefix ? (isLast ? '   ' : '│  ') : '');
    children.forEach((child, i) => {
        out += formatAsciiTree(child, childPrefix, i === children.length - 1);
    });
    return out;
}

export function execCLICommand(rawInput: unknown) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return '';

    const tokens = tokenizeCLI(trimmed);
    if (tokens[0] === 'goaal') {
        tokens.shift();
    }

    const sub = tokens[0] || 'help';

    if (sub === 'help') {
        return [
            'Goaal CLI Commands:',
            '  goaal list                                                 List all goal tabs',
            '  goaal search <words or ID>                                Search tasks in every goal',
            '  goaal tree [tabId]                                         Print ASCII task organogram',
            '  goaal goal create "<title>" [--template key] [--deadline iso]  Create & switch to goal tab',
            '  goaal goal switch <tabId>                                  Switch active goal tab',
            '  goaal goal rename "<title>" [--tab id]                     Rename goal tab & root node',
            '  goaal goal close <tabId>                                   Close a goal tab',
            '  goaal deadline set <iso-or-datetime> [--tab id]            Set goal deadline',
            '  goaal deadline clear [--tab id]                            Clear goal deadline',
            '  goaal task add "<title>" [--parent id] [--done]            Add a task or milestone',
            '  goaal task rename <nodeId> "<title>"                       Rename any node',
            '  goaal task move <nodeId> <parentId> [--position n]         Put a task under another task',
            '  goaal task assign <nodeId> --agent <provider:name> | --person "<name>" | --clear  Say who should do it',
            '  goaal task review <nodeId> [--back]                     Move a finished task to Review, or send it back',
            '  goaal goal review <tabId> --on | --off                  Let finished work wait for your OK',
            '  goaal task collapse <nodeId> [--expand]                    Collapse/expand a branch',
            '  goaal task toggle <nodeId> [--done|--undone]               Toggle task completion',
            '  goaal task delete <nodeId>                                 Delete a task node',
            '  goaal view center | zoom <scale> | pan <x> <y>             Control 2D viewport',
            '  goaal export                                               Output workspace JSON'
        ].join('\n');
    }

    if (sub === 'list') {
        const res = executeMCPTool('list_goals', {});
        return res.goals.map((g) => {
            const activeMark = g.tabId === res.activeTabId ? '* ' : '  ';
            const dlPart = g.countdown ? ` | ${g.countdown.label}` : '';
            return `${activeMark}${g.title} — ${g.progress}% (${g.completedLeaves}/${g.totalLeaves} tasks)${dlPart} [${g.shortId}] [tab: ${g.tabId}]`;
        }).join('\n');
    }

    if (sub === 'search') {
        const { results } = executeMCPTool('search_tasks', { query: tokens.slice(1).join(' ') });
        return results.map(hit => `[${hit.shortId}] ${hit.goal} › ${hit.title}`).join('\n') || 'No tasks match.';
    }

    if (sub === 'tree') {
        const res = executeMCPTool('get_goal_map', { tabId: tokens[1] });
        const headerDl = res.tree.countdown ? `Deadline: ${res.tree.deadline} (${res.tree.countdown.label})\n` : '';
        return headerDl + formatAsciiTree(res.tree).trimEnd();
    }

    if (sub === 'goal' && tokens[1] === 'create') {
        const title = tokens[2] || 'New Agent Goal';
        let template = 'blank';
        let deadline: string | undefined;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--template' && tokens[i + 1]) {
                template = tokens[i + 1];
                i++;
            } else if (tokens[i] === '--deadline' && tokens[i + 1]) {
                deadline = tokens[i + 1];
                i++;
            }
        }
        const created = executeMCPTool('create_goal', { title, template, deadline });
        return `Created goal tab "${created.title}" (${created.tabId})${created.deadline ? ` with deadline ${created.deadline}` : ''}`;
    }

    if (sub === 'goal' && tokens[1] === 'switch') {
        const tabId = tokens[2];
        if (!tabId) return 'Error: tabId required. Example: goaal goal switch <tabId>';
        const switched = executeMCPTool('switch_goal', { tabId });
        return `Switched to goal "${switched.title}" (${switched.activeTabId})`;
    }

    if (sub === 'goal' && tokens[1] === 'rename') {
        const title = tokens[2];
        if (!title) return 'Error: new title required. Example: goaal goal rename "New Goal Title"';
        let tabId: string | undefined;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--tab' && tokens[i + 1]) {
                tabId = tokens[i + 1];
                i++;
            }
        }
        const renamed = executeMCPTool('rename_goal', { title, tabId });
        return `Renamed goal (${renamed.tabId}) to "${renamed.title}"`;
    }

    if (sub === 'goal' && tokens[1] === 'review') {
        const tabId = tokens[2];
        const on = tokens.includes('--on');
        if (!tabId || on === tokens.includes('--off')) return 'Error: usage is goaal goal review <tabId> --on | --off';
        const changed = executeMCPTool('set_review_step', { tabId, on });
        return `Review step ${changed.reviewStep ? 'on' : 'off'} for "${changed.title}"`;
    }

    if (sub === 'goal' && tokens[1] === 'close') {
        const tabId = tokens[2];
        if (!tabId) return 'Error: tabId required. Example: goaal goal close <tabId>';
        const closed = executeMCPTool('close_goal', { tabId });
        return `Closed goal tab ${closed.closedTabId}; active tab is now ${closed.activeTabId}`;
    }

    if (sub === 'deadline') {
        const action = tokens[1];
        let tabId: string | undefined;
        for (let i = 2; i < tokens.length; i++) {
            if (tokens[i] === '--tab' && tokens[i + 1]) {
                tabId = tokens[i + 1];
                i++;
            }
        }
        if (action === 'clear') {
            const cleared = executeMCPTool('set_deadline', { deadline: null, tabId });
            return `Cleared deadline for "${cleared.title}"`;
        }
        if (action === 'set') {
            const val = tokens[2];
            if (!val) return 'Error: provide a deadline date/time. Example: goaal deadline set 2026-12-31T23:59:00';
            const updated = executeMCPTool('set_deadline', { deadline: val, tabId });
            return `Set deadline for "${updated.title}" -> ${updated.deadline} (${updated.countdown})`;
        }
        return 'Usage: goaal deadline set <iso-datetime> | goaal deadline clear';
    }

    if (sub === 'task' && tokens[1] === 'add') {
        const title = tokens[2];
        if (!title) return 'Error: task title required. Example: goaal task add "Draft spec"';
        let parentId: string | undefined;
        let completed = false;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--parent' && tokens[i + 1]) {
                parentId = tokens[i + 1];
                i++;
            } else if (tokens[i] === '--done') {
                completed = true;
            }
        }
        const added = executeMCPTool('add_task', { title, parentId, completed });
        return `Added task "${added.added.title}" [${added.added.id}] under ${added.parentId}`;
    }

    if (sub === 'task' && tokens[1] === 'rename') {
        const nodeId = tokens[2];
        const title = tokens[3];
        if (!nodeId || !title) return 'Error: usage is goaal task rename <nodeId> "<title>"';
        const renamed = executeMCPTool('rename_node', { nodeId, title });
        return `Renamed node ${renamed.nodeId} to "${renamed.title}"`;
    }

    if (sub === 'task' && tokens[1] === 'move') {
        const [nodeId, parentId, option, place] = tokens.slice(2);
        if (!nodeId || !parentId || (option !== undefined && (option !== '--position' || !place))) return 'Error: usage is goaal task move <nodeId> <parentId> [--position n]';
        const moved = executeMCPTool('move_task', { nodeId, parentId, ...(place ? { position: Number(place) } : {}) });
        return `Moved "${moved.title}" [${moved.shortId}] under ${moved.parentShortId}`;
    }

    if (sub === 'task' && tokens[1] === 'assign') {
        const nodeId = tokens[2];
        const [option, value] = tokens.slice(3);
        const assignee = option === '--clear' ? null : value && option === '--agent' ? `agent:${value}` : value && option === '--person' ? `person:${value}` : undefined;
        if (!nodeId || assignee === undefined) return 'Error: usage is goaal task assign <nodeId> --agent <provider:name> | --person "<name>" | --clear';
        const assigned = executeMCPTool('assign_task', { nodeId, assignee });
        return `${assigned.shortId}: ${assigned.assignee ? `assigned to ${personLabel(assigned.assignee)}` : 'assigned to nobody'}`;
    }

    if (sub === 'task' && tokens[1] === 'collapse') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required. Example: goaal task collapse <nodeId> [--expand]';
        const collapsed = tokens.includes('--expand') ? false : true;
        const state = executeMCPTool('set_collapsed', { nodeId, collapsed });
        return `Node ${state.nodeId} ${state.collapsed ? 'collapsed' : 'expanded'}`;
    }

    if (sub === 'task' && tokens[1] === 'toggle') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required. Example: goaal task toggle <nodeId>';
        let completed: boolean | undefined;
        if (tokens.includes('--done')) completed = true;
        if (tokens.includes('--undone')) completed = false;
        const toggled = executeMCPTool('toggle_task', { nodeId, completed });
        return `Node ${toggled.nodeId} completed=${toggled.completed} (Goal progress: ${toggled.goalProgress}%)`;
    }

    if (sub === 'task' && tokens[1] === 'review') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required. Example: goaal task review <nodeId> [--back]';
        const moved = executeMCPTool('set_task_state', { nodeId, state: tokens.includes('--back') ? 'open' : 'review' });
        return `${moved.shortId}: ${STATE_LABELS[moved.state ?? 'open']}`;
    }

    if (sub === 'task' && tokens[1] === 'note') {
        const action = tokens[2];
        const nodeId = tokens[3];
        const value = tokens[4];
        const usage = 'Usage: goaal task note add <id> "<text>" [--check] [--done] | task note check <id> <n> [--done|--undone] | task note set <id> "<notes>"';
        if (!nodeId || value === undefined) return usage;
        let result: NotesResult;
        if (action === 'add') {
            result = executeMCPTool('add_note', { nodeId, text: value, checkbox: tokens.includes('--check'), done: tokens.includes('--done') });
        } else if (action === 'check') {
            const done = tokens.includes('--done') ? true : tokens.includes('--undone') ? false : undefined;
            result = executeMCPTool('check_note', { nodeId, item: Number(value), done });
        } else if (action === 'set') {
            result = executeMCPTool('set_notes', { nodeId, notes: value.replace(/\\n/g, '\n') });
        } else {
            return usage;
        }
        const lines = result.items.map((item) => `  ${item.item}. ${item.done ? '[x]' : '[ ]'} ${item.text}`);
        return [`${result.shortId}: ${result.taskProgress}% (Goal progress: ${result.goalProgress}%)`, ...lines].join('\n');
    }

    if (sub === 'task' && tokens[1] === 'delete') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required.';
        const deleted = executeMCPTool('delete_node', { nodeId });
        return `Deleted node ${deleted.deletedNodeId}`;
    }

    if (sub === 'view') {
        const action = tokens[1] || 'center';
        if (action === 'center') {
            const res = executeMCPTool('set_view', { action: 'center' });
            return `Centered viewport (${Math.round(res.viewport.scale * 100)}%)`;
        }
        if (action === 'zoom') {
            const scale = Number(tokens[2]);
            if (Number.isNaN(scale)) return 'Error: provide a numeric scale (e.g. goaal view zoom 1.25)';
            const res = executeMCPTool('set_view', { action: 'zoom', scale });
            return `Zoom set to ${Math.round(res.viewport.scale * 100)}%`;
        }
        if (action === 'pan') {
            const x = Number(tokens[2]);
            const y = Number(tokens[3]);
            if (Number.isNaN(x) || Number.isNaN(y)) return 'Error: usage is goaal view pan <x> <y>';
            const res = executeMCPTool('set_view', { action: 'pan', x, y });
            return `Panned viewport to (${res.viewport.x}, ${res.viewport.y})`;
        }
        return 'Usage: goaal view center | zoom <scale> | pan <x> <y>';
    }

    if (sub === 'export') {
        return JSON.stringify(executeMCPTool('export_workspace', {}), null, 2);
    }

    return `Unknown command: "${trimmed}". Type "goaal help" for available commands.`;
}

// ---------------------------------------------------------------------------
// window.GoalOrganogramAgent
// ---------------------------------------------------------------------------

// Expose programmatic Agent API on window (tests and external agents drive the app with it).
// It replaces the stand-in from agent-api.ts.
export function installAgentApi(): void {
    window.GoalOrganogramAgent = {
        tools: MCP_TOOLS,
        handleMCP: handleMCPRequest,
        callTool: executeMCPTool,
        execCLI: execCLICommand
    };
}

// ---------------------------------------------------------------------------
// Agent Console dialog helpers (CLI tab, MCP JSON-RPC tab, manifest tab)
// ---------------------------------------------------------------------------

export type ConsoleTab = 'cli' | 'mcp' | 'manifest';

// Text of the output <pre id="bridge-output"> before anything runs.
export const CONSOLE_READY_TEXT = 'Ready. Run a CLI command or MCP JSON-RPC call above.';

// CLI preset buttons: label and the command they run.
export const CLI_PRESETS: { label: string; command: string }[] = [
    { label: 'goaal list', command: 'goaal list' },
    { label: 'goaal tree', command: 'goaal tree' },
    { label: '+ goal tab', command: 'goaal goal create "Ship v2 Release" --template webapp' },
    { label: '+ task', command: 'goaal task add "Write release notes"' },
    { label: 'view center', command: 'goaal view center' },
    { label: 'help', command: 'goaal help' },
];

export const MCP_PRESETS: Record<string, RpcRequest> = {
    'tools/list': { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    'list_goals': { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_goals', arguments: {} } },
    'get_goal_map': { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_goal_map', arguments: {} } },
    'create_goal': {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'create_goal', arguments: { title: 'AI Agent Roadmap', template: 'blank' } }
    },
    'add_task': {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'add_task', arguments: { title: 'Verify offline sync', completed: false } }
    },
    'set_view': {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'set_view', arguments: { action: 'center' } }
    }
};

// MCP preset buttons, in the legacy order: label and MCP_PRESETS key.
export const MCP_PRESET_BUTTONS: { label: string; key: string }[] = [
    { label: 'tools/list', key: 'tools/list' },
    { label: 'call: list_goals', key: 'list_goals' },
    { label: 'call: get_goal_map', key: 'get_goal_map' },
    { label: 'call: create_goal', key: 'create_goal' },
    { label: 'call: add_task', key: 'add_task' },
    { label: 'call: set_view', key: 'set_view' },
];

// Initial content of the MCP JSON textarea.
export const DEFAULT_MCP_INPUT = JSON.stringify(MCP_PRESETS['list_goals'], null, 2);

// Content of the manifest tab (#mcp-schema-preview).
export const MCP_SCHEMA_PREVIEW = JSON.stringify({
    server: 'goaal-mcp',
    protocol: 'MCP / JSON-RPC 2.0',
    tools: MCP_TOOLS
}, null, 2);

// Run a CLI line typed in the console (or a CLI preset); returns the output text.
// Like the legacy console, errors thrown by a tool (e.g. "Goal tab not found: x") propagate:
// catch them and show `Error: ${message}` if you want them in the output.
export function runCliCommand(command: string): string {
    return execCLICommand(command);
}

// Run the MCP JSON typed in the console; returns the pretty-printed JSON-RPC response
// (or a -32700 parse error response for invalid JSON).
export function runMcpJson(text: string): string {
    try {
        const parsed: RpcRequest = JSON.parse(text);
        return JSON.stringify(handleMCPRequest(parsed), null, 2);
    } catch {
        return JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON payload' }
        }, null, 2);
    }
}

// Run an MCP preset: returns the JSON to put in the textarea and the output text.
export function runMcpPreset(key: string): { input: string; output: string } | null {
    const preset = MCP_PRESETS[key];
    if (!preset) return null;
    return { input: JSON.stringify(preset, null, 2), output: JSON.stringify(handleMCPRequest(preset), null, 2) };
}

// The console's "Copy" button (legacy used execCommand only).
export function copyConsoleOutput(text: string): void {
    const helper = document.createElement('textarea');
    helper.value = text;
    document.body.appendChild(helper);
    helper.select();
    try {
        document.execCommand('copy');
        showToast('Console output copied');
    } catch {
        showToast('Could not copy output');
    }
    document.body.removeChild(helper);
}
