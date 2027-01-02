// The task tools for agents: start a task, save progress, hand it on and finish it. They work on the
// task itself, so it needs no chat. The older chat tools share the same record and rules
// (models/task-work.ts), so an agent with either kind sees the other's claim.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AGENT_NAME_PATTERN, MEMBER_PREFIX, parseAgentId, parseAnyAgent, parseMemberAuthor, PROVIDER_PATTERN } from '../shared/agent-identity.ts';
import { mayHaveHandle } from '../shared/known-agents.ts';
import type { GroupedAgent } from '../shared/known-agents.ts';
import { isAttachedPlaybook, openPlaybookSteps, playbooksView } from '../shared/playbooks.ts';
import { resolveNodeId } from '../shared/short-ids.ts';
import { measure, usesReview } from '../shared/task-state.ts';
import { personLabel } from '../shared/task-people.ts';
import { rulesView } from '../shared/task-rules.ts';
import { checklistStats } from '../shared/task-notes.ts';
import { taskInFull } from '../shared/task-outline.ts';
import type { GoalNode } from '../shared/types.ts';
import { brokenRulesAccepted, checkpointFields, contextSchema, hasChat, identifier, isTalk, ruleAnswersInput, text } from '../models/chat-schema.ts';
import type { ChatThread, CheckpointInput } from '../models/chat-schema.ts';
import type { ChatRepository } from '../models/chat-repository.ts';
import { needsInput, ON_CALL_LIMITS, skillsInput, taskNeeds } from '../models/chat-team.ts';
import type { Team } from '../models/chat-team.ts';
import { isOnlyTalk, statusView } from '../models/chat-shared.ts';
import type { SharedChats } from '../models/chat-shared.ts';
import { changeWork, CLAIM_SECONDS, findTask, finishWork, requireOwner } from '../models/task-work.ts';
import type { TaskLookup, ToolNames, WorkAction, WorkArgs, WorkResult } from '../models/task-work.ts';
import { withTaskHint } from './goal-tools.ts';

type FoundTask = Extract<TaskLookup, { exists: true }>;

const TOOLS: ToolNames = { read: 'get_task_work', claim: 'claim_task', resume: 'set_work_status with status ready' };
const taskId = { taskId: identifier.describe('Task ID: the short ID shown in the app (gl_kfm12) or the internal node ID.') };
const claim = {
  ...taskId, agentId: identifier.optional().describe('Your agent ID from claim_task (optional when Goaal can match your active claim).'),
  claimId: identifier.optional().describe('Your claim ID from claim_task (optional when Goaal can match your active claim).'),
};
const context = contextSchema.omit({ dataDirectory: true }).partial().optional().describe('The project folder, branch and files you work on. Only for agents that continue this task: it is never sent to other members of a shared goal.');
const progress = {
  summary: text.describe('What is done so far, in one or two sentences.'),
  completedSteps: checkpointFields.completedSteps.optional(), decisions: checkpointFields.decisions.optional(),
  checks: checkpointFields.checks.optional().describe('Tests or checks you ran, each with its result and evidence.'),
  artifacts: checkpointFields.artifacts.optional(),
  pendingOperations: checkpointFields.pendingOperations.optional().describe('Actions with outside effects that may be half done, so nobody repeats them.'),
  readMessageId: identifier.optional().describe("The last message you have read in the task's chat, if it has one."),
  context,
};
const definition = <Shape extends z.ZodRawShape>(description: string, shape: Shape, readOnly = false, destructive = false) => ({
  description, schema: z.object(shape).strict(), readOnly, destructive,
});

export const WORK_TOOLS = {
  get_task_work: definition('Read one task in full by its ID, without reading the whole goal: its notes, where it is in the goal (path, with the deadline of the goal), all rules that count for it, its subtasks, the tasks that its notes link to, and its files. Also who it is assigned to, who is working on it now, its status, last progress and next step. Works with or without a chat.', taskId, true),
  claim_task: definition(`Start or continue a task, so that no other agent works on it. Needs no chat. Returns your agentId and claim.id, and the same as get_task_work: the full notes, the rules you must follow, the subtasks, the linked tasks, the last progress and the next step. Stays active for ${Math.round(CLAIM_SECONDS / 60)} minutes and extends as you update the task. A task assigned to someone else is refused. Claiming does not assign the task to you. Only start work your user asked for or assigned to you.`, {
    ...taskId,
    providerHandle: z.string().regex(PROVIDER_PATTERN, 'Use lowercase letters, digits and dashes, such as claude-code.').describe('The app you run in, in lowercase: claude-code, codex, chatgpt. If Goaal knows your app from the connection, it uses that handle.'),
    agentName: z.string().regex(AGENT_NAME_PATTERN, 'Use up to 40 letters, digits, spaces, dots, dashes or underscores, such as max.').describe('Your own name, if your user gave you one, such as max. Otherwise the name of your app, such as Claude Code.'),
    bot: z.boolean().optional().describe('Set to true if you are an always-on agent that works by itself, such as Dots or Duet. Members then lists you under Bots. false takes that back.'),
    agentId: identifier.optional().describe('Your agent ID, if you already have one in this goal.'),
    skills: skillsInput.optional(),
    userAgreed: z.boolean().optional().describe('Shared goals only: set to true after your own user said yes to this task. Another member may have added it.'),
  }),
  renew_claim: definition(`Keep your claim for another ${CLAIM_SECONDS} seconds.`, claim),
  save_progress: definition('Save how far the task is and the exact next step, so that any agent can continue if you stop.', { ...claim, ...progress, nextStep: text }),
  hand_off_task: definition('Stop and let another agent continue: saves progress and ends your claim. Use status blocked, with blockers, if something must be fixed first.', {
    ...claim, ...progress, nextStep: text, status: z.enum(['ready', 'blocked']).default('ready'), blockers: checkpointFields.blockers.optional(),
    needs: needsInput.optional().describe('Skills the next step needs. Leave out to keep the current ones; pass [] to clear them.'),
    nextAgent: z.string().trim().regex(/^@?[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/, 'Use an agent name, such as max or @max.').optional()
      .describe(`Who should continue, such as max. Only they are offered it for the first ${ON_CALL_LIMITS.nextAgentWaitMinutes} minutes.`),
  }),
  finish_task: definition('Finish the task and end your claim. In a goal with a review step it moves to Review for your user; in other goals it is completed. Tick its checkboxes and complete its subtasks first. Every acceptance criterion of its chat, if it has one, needs a passed check with that exact name. If the task has rules, answer every one in rules; it is refused otherwise.', {
    ...claim, ...progress, rules: ruleAnswersInput.optional(), brokenRulesAccepted,
    userAgreed: z.boolean().optional().describe('Shared goals only: set to true after your own user said yes to finishing an unclaimed task.'),
  }),
  set_work_status: definition('Pause, cancel or reopen work because the user asked. This ends any claim. paused: stop for now. cancelled: stop for good. ready: unpause, unblock or reopen it, so an agent can claim it again. Also use ready to record that your user agrees to work another member of a shared goal asked for.', {
    ...taskId, status: z.enum(['ready', 'paused', 'cancelled']), userId: identifier.default('user').describe('ID of the user who asked.'), reason: text.describe("Why, in the user's words."),
  }, false, true),
};

export type WorkToolName = keyof typeof WORK_TOOLS;
export const isWorkToolName = (name: string): name is WorkToolName => Object.hasOwn(WORK_TOOLS, name);

interface Args extends Omit<WorkArgs, 'status' | 'context' | 'checkpoint'>, Partial<Omit<CheckpointInput, 'throughMessageId'>> {
  taskId: string;
  claimId?: string;
  status?: string;
  readMessageId?: string;
  userAgreed?: boolean;
  context?: Partial<NonNullable<WorkArgs['context']>>;
}

const ACTIONS: Partial<Record<WorkToolName, WorkAction>> = { claim_task: 'claim', save_progress: 'save', hand_off_task: 'handoff', finish_task: 'finish' };
const STATUS_ACTIONS: Record<string, WorkAction> = { ready: 'resume', paused: 'pause', cancelled: 'cancel' };

// A task nobody has worked on yet.
function newWork(goalId: string, node: GoalNode, dataDirectory: string | undefined, time: string): ChatThread {
  return {
    id: `work_${randomUUID()}`, goalId, taskId: node.id, title: node.title.trim().slice(0, 20000) || 'Untitled', status: 'ready', revision: 0,
    createdAt: time, updatedAt: time, agents: [], lease: null, messages: [],
    request: { messageId: null, objective: node.title.trim().slice(0, 20000) || 'Untitled', acceptanceCriteria: [], constraints: [] },
    context: { projectRoot: null, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [], dataDirectory },
    checkpoint: { throughMessageId: null, summary: 'Work has not started.', completedSteps: [], nextStep: 'Read the task and begin the first step.', blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [], updatedAt: time },
  };
}

// Messages the agent has not read yet. The newest ones, short, so that a claim stays small.
function chatView(thread: ChatThread) {
  if (!hasChat(thread)) return null;
  const unread = thread.messages.slice(thread.messages.findIndex(message => message.id === thread.checkpoint.throughMessageId) + 1);
  return {
    chatId: thread.id, unreadCount: unread.length, latestMessageId: thread.messages.at(-1)!.id,
    latest: unread.slice(-3).map(({ id, author, type, body }) => ({ id, from: author.id, type, preview: body.slice(0, 300), ...(parseMemberAuthor(author.id) ? { fromMember: true } : {}) })),
    ...(unread.length ? { note: 'Read the chat with goaal_chat_get_thread before you continue.' } : {}),
  };
}

function workView(repository: ChatRepository, task: FoundTask, thread: ChatThread | undefined, team: Team, shared: SharedChats) {
  const { node, root, goalId } = task;
  const now = repository.now();
  const lease = thread?.lease;
  const active = lease && Date.parse(lease.expiresAt) > now ? parseAnyAgent(lease.agentId)?.name ?? lease.agentId : null;
  const needs = taskNeeds(team, node.id);
  const view = thread && hasChat(thread) ? statusView(thread, shared) : null;
  const playbooks = playbooksView(node);
  return {
    task: { taskId: node.id, shortId: node.shortId ?? null, goalId, title: node.title, state: measure(node, usesReview(root)).state },
    ...rulesView(root, node.id),
    ...(playbooks ? { playbooks } : {}),
    assignedTo: node.assignee ? personLabel(node.assignee) : null,
    workingNow: active,
    status: thread && isOnlyTalk(thread, shared) ? 'not_started' : view?.status ?? thread?.status ?? 'not_started',
    ...(lease && !active ? { claimExpired: true } : {}),
    ...(view?.needsUserOk ? { needsUserOk: true } : {}),
    ...(thread ? { progress: thread.checkpoint } : {}),
    needs: needs?.needs ?? [], nextAgent: needs?.nextAgent ?? null,
    ...(thread && hasChat(thread) ? { request: thread.request } : {}),
    chat: thread ? chatView(thread) : null,
  };
}

// What still has to be done in the task, so that finishing never ticks something by itself.
function openParts({ node, root }: FoundTask): string[] {
  const reviewOn = usesReview(root);
  const { done, total } = checklistStats(node.notes);
  const open = (node.children ?? []).filter(child => !isAttachedPlaybook(child) && measure(child, reviewOn).state !== 'complete').map(child => `"${child.title}"`);
  return [
    ...(done < total ? [`${total - done} open checkbox${total - done === 1 ? '' : 'es'}`] : []),
    ...(open.length ? [`open subtasks: ${open.slice(0, 5).join(', ')}${open.length > 5 ? ` and ${open.length - 5} more` : ''}`] : []),
  ];
}

export async function callWorkTool(repository: ChatRepository, name: string, input: unknown = {}, { agent, session }: { agent?: GroupedAgent; session?: string } = {}): Promise<Record<string, unknown>> {
  if (!isWorkToolName(name)) throw new Error(`Unknown task tool: ${name}`);
  const args = WORK_TOOLS[name].schema.parse(input) as unknown as Args;
  if ([args.userId, args.agentId].some(id => id?.startsWith(MEMBER_PREFIX))) throw new Error(`IDs that start with ${MEMBER_PREFIX} belong to other members of a shared goal. Use your own.`);
  const workspace = (await repository.workspace.read()).workspace ?? { tabs: [] };
  const task = findTask(workspace, withTaskHint(() => resolveNodeId(workspace, args.taskId)));
  if (!task.exists) throw new Error(`Task not found: ${args.taskId}. Call search_tasks or get_goal_map to find task IDs.`);
  const { node, goalId, root } = task;
  if (name === 'get_task_work') {
    const thread = (await repository.readGoal(goalId)).find(item => item.taskId === node.id);
    return { ...workView(repository, task, thread, await repository.readGoalTeam(goalId), await repository.readGoalShared(goalId)), ...taskInFull(workspace, root, node) };
  }

  const action = name === 'set_work_status' ? STATUS_ACTIONS[args.status!] : ACTIONS[name];
  const state = measure(node, usesReview(root)).state;
  const checkSharedStart = async (): Promise<void> => {
    if (state !== 'open') throw new Error(state === 'review' ? 'This task is in Review and waits for the user.' : 'This task is already complete. If your user wants more work on it, they need to reopen it first.');
    const isShared = await repository.mayHoldOthersTasks({ id: goalId, tree: root });
    const known = (await repository.readGoal(goalId)).some(item => item.taskId === node.id && !isTalk(item)) && !(await repository.readGoalShared(goalId)).asks?.includes(node.id);
    if (isShared && !known && !args.userAgreed) throw new Error('Other people can change this goal, and one of them may have added this task. Ask your own user first. If they agree, call claim_task again with userAgreed true.');
  };
  if (action === 'claim') await checkSharedStart();
  if (action === 'resume' && state === 'complete') throw new Error('This task is complete. Reopen the task itself first, if your user asks: set_task_state, or toggle_task in goals without a review step.');
  const openSteps = openPlaybookSteps(node);
  if (action === 'finish' && openSteps.length) {
    throw new Error(`Not finished yet: open playbook steps: ${openSteps.slice(0, 5).join(', ')}${openSteps.length > 5 ? ` and ${openSteps.length - 5} more` : ''}. Complete every playbook step (toggle_task) before finishing.`);
  }
  const left = openParts(task);
  if (action === 'finish' && !usesReview(root) && left.length) throw new Error(`Not finished yet: ${left.join('; ')}. Do or tick them first, or hand the task off with hand_off_task.`);

  let done: WorkResult | undefined;
  const result = await repository.change(goalId, async (threads, _earlier, team, shared): Promise<Record<string, unknown>> => {
    const time = new Date(repository.now()).toISOString();
    let thread = threads.find(item => item.taskId === node.id);
    const canFinishDirectly = action === 'finish' && !args.claimId && (!thread || (thread.status === 'ready' && !thread.lease));
    if (canFinishDirectly) {
      await checkSharedStart();
      if (!thread) {
        thread = newWork(goalId, node, repository.directory, time);
        threads.push(thread);
      }
      const given = args.agentId ? parseAgentId(args.agentId) : null;
      const providerHandle = given?.provider ?? agent?.provider ?? 'agent';
      const agentName = given?.name ?? agent?.name ?? 'agent';
      const claimed = await changeWork(repository, { thread, team, shared }, 'claim', {
        providerHandle, agentName, session, ...(args.agentId && thread.agents.some(item => item.id === args.agentId) ? { agentId: args.agentId } : {}),
      }, TOOLS);
      args.agentId = claimed.agentId;
      args.claimId = thread.lease?.id;
    } else if (!thread) {
      if (action !== 'claim' && name !== 'set_work_status') throw new Error('Nobody has started this task yet. Call claim_task first.');
      if (action === 'resume') throw new Error('Nobody has started this task yet, so there is nothing to reopen. Call claim_task to start it.');
      thread = newWork(goalId, node, repository.directory, time);
      threads.push(thread);
    }
    // Fill omitted agentId/claimId from the task's active claim when compatible with the caller. Never from the claim of
    // another person's agent.
    if (thread.status === 'in_progress' && thread.lease && !parseMemberAuthor(thread.lease.agentId) && (name === 'renew_claim' || action === 'save' || action === 'handoff' || action === 'finish')) {
      const owner = parseAgentId(thread.lease.agentId);
      const agentMatches = !agent || (owner !== null && mayHaveHandle(owner.provider, agent));
      if (agentMatches && (!args.agentId || args.agentId === thread.lease.agentId) && (!args.claimId || args.claimId === thread.lease.id)) {
        args.agentId ??= thread.lease.agentId;
        args.claimId ??= thread.lease.id;
      }
    }
    const leaseId = args.claimId;
    if (name === 'renew_claim') {
      const lease = requireOwner(repository, thread, { agentId: args.agentId, leaseId }, TOOLS, { allowExpired: true });
      lease.heartbeatAt = time;
      lease.expiresAt = new Date(repository.now() + CLAIM_SECONDS * 1000).toISOString();
      return { taskId: node.id, claim: { id: lease.id, expiresAt: lease.expiresAt }, chat: chatView(thread) };
    }
    const last = thread.checkpoint;
    const checkpoint: CheckpointInput | undefined = args.summary === undefined ? undefined : {
      // Without readMessageId, newer messages stay unread.
      throughMessageId: args.readMessageId ?? last.throughMessageId ?? '',
      summary: args.summary, nextStep: args.nextStep ?? null,
      // What is left out stays as it was. Blockers do not: work goes on, so they are solved.
      completedSteps: args.completedSteps ?? last.completedSteps, decisions: args.decisions ?? last.decisions, artifacts: args.artifacts ?? last.artifacts,
      checks: args.checks ?? last.checks, pendingOperations: args.pendingOperations ?? last.pendingOperations, blockers: args.blockers ?? [],
    };
    const { dataDirectory: _, ...oldContext } = thread.context;
    done = await changeWork(repository, { thread, team, shared }, action!, {
      ...args, reopens: true, leaseId, session, checkpoint, status: args.status === 'blocked' ? 'blocked' : 'ready',
      context: args.context ? { ...oldContext, ...args.context } : undefined,
    }, TOOLS);
    const { lease } = thread;
    return {
      ...(done.agentId ? { agentId: done.agentId } : {}),
      ...(lease ? { claim: { id: lease.id, expiresAt: lease.expiresAt } } : {}),
      ...workView(repository, task, thread, team, shared),
      ...(action === 'claim' ? taskInFull(workspace, root, node) : {}),
    };
  });
  if (!done) return result;
  const saved = await finishWork(repository, node.id, action!, done, { completes: true });
  if (!('taskState' in saved) || !saved.taskState) return { ...result, ...saved };
  return { ...result, task: { ...(result.task as object), state: saved.taskState }, ...(action === 'finish' && left.length ? { stillOpen: left } : {}) };
}
