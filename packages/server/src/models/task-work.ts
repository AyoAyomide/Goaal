// Work on a task: who does it now, how far it is, and how it is handed on. The task tools
// (tools/work-tools.ts) and the older chat tools (tools/chat-tools.ts) both use these rules, on the
// same record, so a task never has two owners. A chat is optional: if the task has one, it is told
// what happens here.
import { randomUUID } from 'node:crypto';
import { measure, setTaskState, settleReview, usesReview } from '../shared/task-state.ts';
import type { TaskState } from '../shared/task-state.ts';
import { agentSessionId, parseAgentId, parseMemberAuthor } from '../shared/agent-identity.ts';
import type { AgentIdentity } from '../shared/agent-identity.ts';
import { calledNames, mayHaveHandle } from '../shared/known-agents.ts';
import type { GroupedAgent } from '../shared/known-agents.ts';
import { answerRules } from '../shared/task-rules.ts';
import type { AnswerInput } from '../shared/task-rules.ts';
import { isAssignedTo, parsePerson, personLabel, personRef, recordWorker } from '../shared/task-people.ts';
import { hasChat, isTalk, isTerminal } from './chat-schema.ts';
import type { ChatContext, ChatMessage, ChatThread, CheckpointInput } from './chat-schema.ts';
import type { ChatRepository } from './chat-repository.ts';
import { agentSkills, rememberSkills, setTaskNeeds, splitSkills, taskNeeds } from './chat-team.ts';
import type { Skill, Team } from './chat-team.ts';
import { CLAIMED, RECOVERED, statusChangeId, statusView } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';
import type { GoalNode, RuleAnswer, Workspace } from '../shared/types.ts';

export const CLAIM_SECONDS = 900;

// The tools that errors point to: those the agent is using.
export interface ToolNames { read: string; claim: string; resume: string }

export type TaskLookup = { exists: true; goalId: string; root: GoalNode; node: GoalNode } | { exists: false };
export interface NewMessage {
  author: ChatMessage['author'];
  type: ChatMessage['type'];
  body: string;
  replyTo?: string | null;
  clientRequestId?: string;
}

export function findTask(workspace: Workspace | null, id: string): TaskLookup {
  function find(node: GoalNode): GoalNode | undefined {
    if (node.id === id) return node;
    for (const child of node.children || []) { const result = find(child); if (result) return result; }
  }
  for (const goal of workspace?.tabs || []) {
    const node = find(goal.tree);
    if (node) return { exists: true, goalId: goal.id, root: goal.tree, node };
  }
  return { exists: false };
}

export const needsOk = (tools: ToolNames): string => `Another member wants this work done. Ask your own user first. Only if they agree, call ${tools.resume}, then claim the task.`;

// A task that is assigned can only be worked on by its assignee.
export function requireAssignee(node: GoalNode, agent: AgentIdentity): void {
  if (!node.assignee || isAssignedTo(node.assignee, agent)) return;
  const member = parsePerson(node.assignee)?.memberId ? ', of another member of this shared goal' : '';
  throw new Error(`This task is assigned to ${personLabel(node.assignee)}${member}. Leave it to them. If your user wants you to do it, ask them to reassign it (assign_task, or goaal task assign in the CLI).`);
}

// Notes on the task itself who works on it and, in a goal with a review step, moves it: to Review when
// its chat is finished, to Open when the user sends it back. It runs once the chat is saved, so the
// goal and the chat are never locked together, and a failure here does not undo what the chat says.
export async function saveTask(repository: ChatRepository, taskId: string, { worker, finished = false, reopened = false, completes = false }: { worker?: string; finished?: boolean; reopened?: boolean; completes?: boolean }): Promise<{ taskState?: TaskState; task?: ReturnType<typeof linkedTask>; taskNotSaved?: string }> {
  try {
    return await repository.workspace.update(workspace => {
      const task = findTask(workspace, taskId);
      if (!task.exists) throw new Error('The task was deleted.');
      const { root, node } = task;
      if (worker) recordWorker(node, worker, new Date(repository.now()).toISOString(), finished);
      if (!usesReview(root)) {
        if (!finished || !completes) return {};
        setTaskState(root, node, 'complete');
        return { taskState: 'complete' as const, task: linkedTask(task) };
      }
      const stateNow = (): TaskState => measure(node, true).state;
      if (finished && stateNow() === 'open') setTaskState(root, node, 'review');
      if (reopened && stateNow() !== 'open') setTaskState(root, node, 'open');
      settleReview(root);
      return finished || reopened ? { taskState: stateNow(), task: linkedTask(task) } : {};
    });
  } catch (error) { return { taskNotSaved: (error as Error).message }; }
}

export const SENT_BACK_BY_USER = 'The user sent this back: ';

// Makes a finished chat ready again, with what the user wants changed as its next step.
export function reopen(thread: ChatThread, userId: string, reason: string, time: string): ChatMessage | undefined {
  thread.status = 'ready';
  thread.statusAt = time;
  delete thread.checkpoint.rules;
  thread.checkpoint.nextStep = SENT_BACK_BY_USER + reason;
  return note(thread, { author: { kind: 'user', id: userId }, type: 'decision', body: `ready: ${reason}`, clientRequestId: statusChangeId() }, time);
}

export function claimStatus(repository: ChatRepository, thread: ChatThread, task: TaskLookup, open: boolean) {
  const leaseExpired = Boolean(thread.lease && Date.parse(thread.lease.expiresAt) <= repository.now());
  const claimable = task.exists && open && (thread.status === 'ready' || (thread.status === 'in_progress' && leaseExpired));
  return { leaseExpired, claimable };
}

export function linkedTask(task: TaskLookup, includeNotes = true) {
  if (!task.exists) return task;
  const { id, title, notes } = task.node;
  const state = measure(task.node, usesReview(task.root)).state;
  return { exists: true, goalId: task.goalId, node: { id, title, ...(includeNotes ? { notes } : {}), state, completed: state === 'complete' } };
}

export function append(thread: Pick<ChatThread, 'messages' | 'updatedAt'>, { author, type, body, replyTo = null, clientRequestId = randomUUID() }: NewMessage, time: string): ChatMessage {
  if (replyTo && !thread.messages.some(message => message.id === replyTo)) throw new Error('Reply message not found in this chat. Call goaal_chat_get_thread to see its message ids.');
  const message: ChatMessage = { id: `msg_${randomUUID()}`, clientRequestId, sequence: thread.messages.length + 1, author, type, createdAt: time, replyTo, body };
  thread.messages.push(message);
  thread.updatedAt = time;
  return message;
}

// Tells the chat, if the task has one, what happened to the work. It only informs: the work record is
// what counts.
export function note(thread: ChatThread, message: NewMessage, time: string): ChatMessage | undefined {
  thread.updatedAt = time;
  return hasChat(thread) ? append(thread, { ...message, replyTo: thread.request.messageId }, time) : undefined;
}

export function requireOwner(repository: ChatRepository, thread: ChatThread, args: { agentId?: string; leaseId?: string }, tools: ToolNames, { allowExpired = false } = {}): NonNullable<ChatThread['lease']> {
  // The claim of another person's agent is never yours, whatever IDs you pass.
  const isOthers = Boolean(thread.lease && parseMemberAuthor(thread.lease.agentId));
  const expired = !allowExpired && (!thread.lease || Date.parse(thread.lease.expiresAt) <= repository.now());
  if (thread.status !== 'in_progress' || !thread.lease || isOthers || thread.lease.agentId !== args.agentId ||
      thread.lease.id !== args.leaseId || expired) {
    throw new Error(`You need a current lease for this task: your claim ended, or was never made. Call ${tools.read}, then ${tools.claim}, before you continue.`);
  }
  return thread.lease;
}

// Piggybacks a claim renewal onto an existing task mutation so active agents don't flip to "stopped"
// without adding extra requests. No-op when the task has no in-progress claim for this agent. It also brings back a claim
// that ended, but not for `isCommand`: the goaal command without a known agent, which anyone can type in a terminal.
export async function touchActiveClaim(repository: ChatRepository, taskId: string, { agent, isCommand = false }: { agent?: GroupedAgent; isCommand?: boolean } = {}): Promise<void> {
  const { workspace } = await repository.workspace.read();
  const task = findTask(workspace, taskId);
  if (!task.exists) return;
  const existing = (await repository.readGoal(task.goalId)).find(item => item.taskId === task.node.id);
  if (!existing || existing.status !== 'in_progress' || !existing.lease || parseMemberAuthor(existing.lease.agentId)) return;
  const owner = parseAgentId(existing.lease.agentId);
  if (agent && (!owner || !mayHaveHandle(owner.provider, agent))) return;
  await repository.change(task.goalId, async threads => {
    const thread = threads.find(item => item.taskId === task.node.id);
    if (!thread || thread.status !== 'in_progress' || !thread.lease || parseMemberAuthor(thread.lease.agentId)) return;
    const current = parseAgentId(thread.lease.agentId);
    if (agent && (!current || !mayHaveHandle(current.provider, agent))) return;
    const now = repository.now();
    if (isCommand && !agent && Date.parse(thread.lease.expiresAt) <= now) return;
    const time = new Date(now).toISOString();
    thread.lease.heartbeatAt = time;
    thread.lease.expiresAt = new Date(now + CLAIM_SECONDS * 1000).toISOString();
  });
}

// Agents and tools speak for an agent that joined or claimed this chat.
export function requireJoined(thread: ChatThread, agentId: string | undefined): void {
  if (!thread.agents.some(agent => agent.id === agentId)) {
    throw new Error('Join this chat first (goaal_chat_join) and post with the agentId it returns.');
  }
}

export function addAgent(thread: ChatThread, provider: string, name: string, time: string): string {
  const id = agentSessionId({ provider, name }, randomUUID().slice(0, 8));
  thread.agents.push({ id, joinedAt: time });
  return id;
}

export function saveCheckpoint(thread: ChatThread, checkpoint: CheckpointInput, time: string, author: ChatMessage['author'], type: ChatMessage['type'], ending = ''): ChatMessage | undefined {
  if (!hasChat(thread)) {
    thread.checkpoint = { ...checkpoint, throughMessageId: null, updatedAt: time };
    thread.updatedAt = time;
    return undefined;
  }
  const position = (id: string | null): number => thread.messages.findIndex(message => message.id === id);
  const read = position(checkpoint.throughMessageId);
  // Empty: nothing in the chat was read yet.
  if (read < 0 && checkpoint.throughMessageId) throw new Error('Checkpoint throughMessageId is not a message in this chat. Use the last message you have read.');
  if (read < position(thread.checkpoint.throughMessageId)) throw new Error('Checkpoint throughMessageId is older than the saved checkpoint. Read the newer messages first.');
  const unread = thread.messages.slice(read + 1);
  if (type === 'completion' && unread.some(message => message.author.kind === 'user' && !parseMemberAuthor(message.author.id))) {
    throw new Error('Unread user messages: read the chat before completing it.');
  }
  const body = ending ? `${checkpoint.summary.slice(0, 20000 - ending.length - 1)} ${ending}` : checkpoint.summary;
  const message = append(thread, { replyTo: thread.request.messageId, author, type, body }, time);
  // With nothing unread in between, the checkpoint also covers its own message.
  thread.checkpoint = { ...checkpoint, throughMessageId: unread.length ? checkpoint.throughMessageId || null : message.id, updatedAt: time };
  return message;
}


export type WorkAction = 'claim' | 'save' | 'handoff' | 'finish' | 'pause' | 'resume' | 'cancel';

export interface WorkArgs {
  providerHandle?: string;
  agentName?: string;
  agentId?: string;
  skills?: string[];
  leaseId?: string;
  // Claiming only: the connection that claims, if it is known.
  session?: string;
  userId?: string;
  reason?: string;
  checkpoint?: CheckpointInput;
  context?: Omit<ChatContext, 'dataDirectory'>;
  status?: 'ready' | 'blocked';
  needs?: Skill[];
  nextAgent?: string;
  // Finishing only: the answers to the task's rules.
  rules?: AnswerInput[];
  brokenRulesAccepted?: boolean;
  // Finished or cancelled work may be opened again, also without a review step.
  reopens?: boolean;
}

export interface WorkPlace { thread: ChatThread; team: Team; shared: SharedChats }

export interface WorkResult { message?: ChatMessage; agentId?: string; reopened?: boolean }

// The ID of a claim also says which connection made it. Two sessions of one app look the same otherwise.
const leasePrefix = (session: string): string => `lease_${session}_`;
const newLeaseId = (session?: string): string => `${session ? leasePrefix(session) : 'lease_'}${randomUUID()}`;
export const isClaimOf = (session: string, leaseId: string): boolean => leaseId.startsWith(leasePrefix(session));

// Changes one task's work record. Runs under the goal's chat lock.
export async function changeWork(repository: ChatRepository, { thread, team, shared }: WorkPlace, action: WorkAction, args: WorkArgs, tools: ToolNames): Promise<WorkResult> {
  const now = repository.now();
  const time = new Date(now).toISOString();
  let message: ChatMessage | undefined;
  let agentId: string | undefined;
  if (action === 'claim') {
    const task = findTask((await repository.workspace.read()).workspace, thread.taskId);
    const other = statusView(thread, shared);
    // Without a chat, claim_task asked already whether the user agrees.
    if (!hasChat(thread)) other.needsUserOk = false;
    // Nor does it ask there when people only talk. That of another member waits as paused.
    if (isTalk(thread) && !other.needsUserOk) thread.status = 'ready';
    const current = claimStatus(repository, thread, task, other.open);
    if (!task.exists) throw new Error('The linked task was deleted. Chat history is preserved, but this task cannot be claimed.');
    if (other.needsUserOk) throw new Error(`This task cannot be claimed yet. ${needsOk(tools)}`);
    if (!other.open) throw new Error(`Another member set this task to ${other.status}. Read the chat. If your user still wants it done here, call ${tools.resume} first.`);
    if (!current.claimable) throw new Error(`Task cannot be claimed: ${thread.status}${thread.lease ? `, owned by ${thread.lease.agentId}` : ''}. Call ${tools.read} to see its status.`);
    requireAssignee(task.node, { provider: args.providerHandle!, name: args.agentName! });
    const said = args.skills ? splitSkills(args.skills) : null;
    const known = args.agentId ? agentSkills(team, args.agentId) : null;
    if (args.agentId) {
      const joined = parseAgentId(args.agentId);
      if (joined?.provider !== args.providerHandle || joined?.name !== args.agentName) throw new Error('That agentId belongs to another agent. Leave it out to get your own.');
      // An ID from going on call in this goal also counts as joined.
      if (!known) requireJoined(thread, args.agentId);
    }
    const skills = (said ?? known)?.skills ?? [];
    const lacking = (taskNeeds(team, thread.taskId)?.needs ?? []).filter(skill => !skills.includes(skill));
    if (lacking.length) {
      throw new Error(`This task needs skills you did not list: ${lacking.join(', ')}. Leave it for an agent that has them. If you can use them in this session, pass skills to ${tools.claim} or call goaal_chat_set_skills.`);
    }
    agentId = args.agentId ?? addAgent(thread, args.providerHandle!, args.agentName!, time);
    if (!thread.agents.some(agent => agent.id === agentId)) thread.agents.push({ id: agentId, joinedAt: time });
    if (said) rememberSkills(team, { id: agentId, provider: args.providerHandle!, name: args.agentName!, ...said }, time);
    thread.status = 'in_progress';
    thread.lease = { id: newLeaseId(args.session), agentId, heartbeatAt: time, expiresAt: new Date(now + CLAIM_SECONDS * 1000).toISOString() };
    thread.statusAt = time;
    message = note(thread, { author: { kind: 'agent', id: agentId }, type: 'progress', body: current.leaseExpired ? RECOVERED : CLAIMED }, time);
  } else if (action === 'pause' || action === 'resume' || action === 'cancel') {
    const task = findTask((await repository.workspace.read()).workspace, thread.taskId);
    if (action === 'resume' && task.exists && (thread.status === 'done' ? usesReview(task.root) || args.reopens : thread.status === 'cancelled' && args.reopens)) {
      message = reopen(thread, args.userId!, args.reason!, time);
      thread.revision++;
      return { message, reopened: true };
    }
    if (isTerminal(thread.status)) throw new Error(`Cannot change a ${thread.status} task.`);
    const waitsForOk = statusView(thread, shared).needsUserOk && !(thread.lease && Date.parse(thread.lease.expiresAt) > now);
    if (action === 'resume' && !['blocked', 'paused'].includes(thread.status) && statusView(thread, shared).open && !waitsForOk) throw new Error('Only paused or blocked tasks can be returned to ready. Use claim to start ready work.');
    thread.status = action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'ready';
    thread.statusAt = time;
    thread.lease = null;
    message = note(thread, { author: { kind: 'user', id: args.userId! }, type: 'decision', body: `${thread.status}: ${args.reason}`, clientRequestId: statusChangeId() }, time);
    if (thread.status === 'cancelled') thread.checkpoint.nextStep = null;
    // Agents on call for this task only stop when the user pauses or cancels it.
    if (thread.status !== 'ready') team.onCall = team.onCall.filter(entry => entry.taskId !== thread.taskId);
    if (thread.status === 'ready') thread.checkpoint.blockers = [];
  } else {
    const lease = requireOwner(repository, thread, args, tools, { allowExpired: true });
    const checkpoint = args.checkpoint!;
    const finishing = action === 'finish';
    if (finishing) {
      if (checkpoint.nextStep !== null || checkpoint.blockers.length || checkpoint.pendingOperations.some(item => item.state !== 'confirmed')) {
        throw new Error('Completion requires no next step, blockers, or unfinished operations.');
      }
      if (checkpoint.checks.some(check => check.result !== 'passed') || thread.request.acceptanceCriteria.some(criterion => !checkpoint.checks.some(check => check.name === criterion && check.result === 'passed'))) {
        throw new Error('Each acceptance criterion needs a passed check with evidence, named with the exact text of the criterion. All recorded checks must pass. Criteria: ' + JSON.stringify(thread.request.acceptanceCriteria));
      }
    } else if (!checkpoint.nextStep) throw new Error('A checkpoint needs a concrete next step.');
    if (action === 'handoff' && args.status === 'blocked' && !checkpoint.blockers.length) throw new Error('A blocked handoff must explain its blockers.');
    if (action === 'handoff' && args.status === 'ready' && checkpoint.blockers.length) throw new Error('Resolve blockers or hand off with status blocked.');
    let ending = '';
    let rules: RuleAnswer[] = [];
    if (finishing) {
      const task = findTask((await repository.workspace.read()).workspace, thread.taskId);
      if (task.exists) rules = answerRules(task.root, task.node.id, args.rules, { reviewOn: usesReview(task.root), accepted: args.brokenRulesAccepted });
      const broken = rules.filter(answer => !answer.followed);
      if (broken.length) ending = `Rules not followed: ${broken.map(({ text, note }) => `"${text}" (${note})`).join('; ')}`.slice(0, 10000);
    }
    if (action === 'handoff') {
      const needs = args.needs ? [...new Set(args.needs)] : taskNeeds(team, thread.taskId)?.needs ?? [];
      const next = args.nextAgent?.replace(/^@/, '') ?? null;
      const task = findTask((await repository.workspace.read()).workspace, thread.taskId);
      const assignee = task.exists ? task.node.assignee : undefined;
      const person = parsePerson(assignee);
      const names = person?.kind === 'agent' ? calledNames({ provider: person.provider!, name: person.name }) : [person?.name.toLowerCase()];
      if (next && assignee && !names.includes(next.toLowerCase())) {
        throw new Error(`This task is assigned to ${personLabel(assignee)}, so it cannot go to ${next}. Ask your user to reassign it (assign_task) first, or hand off without nextAgent.`);
      }
      setTaskNeeds(team, thread.taskId, needs, next, time);
      ending = [next ? `Next: @${next}.` : '', needs.length ? `Needs: ${needs.join(', ')}.` : ''].filter(Boolean).join(' ');
    }
    message = saveCheckpoint(thread, checkpoint, time, { kind: 'agent', id: args.agentId! }, finishing ? 'completion' : action === 'handoff' ? 'handoff' : 'progress', ending);
    if (rules.length) thread.checkpoint.rules = rules;
    if (args.context) thread.context = { ...args.context, dataDirectory: repository.directory };
    if (finishing || action === 'handoff') {
      thread.status = finishing ? 'done' : args.status!;
      thread.statusAt = time;
      thread.lease = null;
    } else {
      // Saving progress keeps the claim fresh without requiring a separate renew_claim call.
      lease.heartbeatAt = time;
      lease.expiresAt = new Date(now + CLAIM_SECONDS * 1000).toISOString();
    }
  }
  thread.revision++;
  return { message, agentId: agentId ?? args.agentId };
}

// Writes the result on the task itself, once the work record is saved. `completes`: finished work also
// completes the task in a goal without a review step. The older chat tools leave that to toggle_task.
export async function finishWork(repository: ChatRepository, taskId: string, action: WorkAction, { agentId, reopened }: WorkResult, { completes = false } = {}) {
  if (reopened) return saveTask(repository, taskId, { reopened: true });
  if (action !== 'claim' && action !== 'finish') return {};
  // Agent IDs from before names and providers say nothing about who it is.
  const worker = parseAgentId(agentId ?? '');
  return saveTask(repository, taskId, { ...(worker ? { worker: personRef({ kind: 'agent', ...worker }) } : {}), finished: action === 'finish', completes });
}
