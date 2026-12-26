// Agents that keep work moving while the user is away: they go on call for a goal, check their
// inbox on their own schedule, and leave when nothing is left. A check is a signal to look, not
// permission to act: agents still only claim ready tasks from chats the user created.
import { randomUUID } from 'node:crypto';
import { resolveTabId } from '../../app/src/short-ids.ts';
import { agentSessionId, parseAgentId, parseMemberAuthor } from '../../app/src/agent-identity.ts';
import { personRef, samePerson } from '../../app/src/task-people.ts';
import { taskStates } from '../../app/src/task-state.ts';
import { withTaskHint } from './goal-tools.ts';
import {
  agentSkills, hasEnded, mentions, ON_CALL_LIMITS, onCallView, rememberSkills, reservedFor, splitSkills, taskNeeds,
} from './chat-team.ts';
import type { OnCallEntry, Team } from './chat-team.ts';
import { statusView } from './chat-shared.ts';
import { sharedGoals } from './share-sync.ts';
import type { ChatRepository } from './chat-repository.ts';
import type { ChatThread } from './chat-schema.ts';
import type { GoalNode, Workspace } from '../../app/src/types.ts';

const MINUTE = 60_000;
const LOOK_BACK_MS = 24 * 3600_000;
const SNIPPET = 300;
const OPEN = new Set(['ready', 'in_progress', 'blocked']);

const SIGN_OFF = 'Remove your schedule and post a short "signing off" message in the chats you worked in.';

export interface OnCallArgs {
  action?: 'start' | 'check' | 'leave' | 'list';
  goalId?: string;
  agentId?: string;
  providerHandle?: string;
  agentName?: string;
  skills?: string[];
  intervalMinutes?: number;
  hours?: number;
  wakeMethod?: string;
  taskId?: string;
}

const iso = (time: number): string => new Date(time).toISOString();

// Every task in the workspace, by ID, with its short ID.
function tasks(workspace: Workspace | null): Map<string, GoalNode> {
  const found = new Map<string, GoalNode>();
  const walk = (node: GoalNode) => { found.set(node.id, node); for (const child of node.children || []) walk(child); };
  for (const goal of workspace?.tabs || []) walk(goal.tree);
  return found;
}

async function resolveGoal(repository: ChatRepository, value: string): Promise<string> {
  const { workspace } = await repository.workspace.read();
  const goals = workspace ?? { tabs: [] };
  const goalId = withTaskHint(() => resolveTabId(goals, value));
  if (!goals.tabs.some(tab => tab.id === goalId)) throw new Error(`Goal not found: ${value}. Call list_goals (goaal list in the CLI) to see goal IDs.`);
  return goalId;
}

// Goals whose team file knows this agent.
async function goalsOf(repository: ChatRepository, agentId: string, where: (team: Team) => boolean = team =>
  team.onCall.some(entry => entry.agentId === agentId) || team.agents.some(agent => agent.id === agentId)): Promise<string[]> {
  const found: string[] = [];
  for (const goalId of await repository.goalIds()) if (where(await repository.readGoalTeam(goalId))) found.push(goalId);
  return found;
}

function identityOf(team: Team, agentId: string): { provider: string; name: string } | null {
  const known = team.onCall.find(entry => entry.agentId === agentId) ?? team.agents.find(agent => agent.id === agentId);
  return known ? { provider: known.provider, name: known.name } : parseAgentId(agentId);
}

export async function setSkills(repository: ChatRepository, args: { agentId?: string; skills?: string[]; goalId?: string }): Promise<Record<string, unknown>> {
  const agentId = args.agentId!;
  const said = splitSkills(args.skills!);
  const goals = args.goalId ? [await resolveGoal(repository, args.goalId)] : await goalsOf(repository, agentId);
  if (!goals.length) throw new Error('No goal knows this agent yet. Join a chat (goaal_chat_join) or go on call (goaal_chat_on_call) first, or pass goalId.');
  for (const goalId of goals) {
    await repository.change(goalId, async (_threads, _earlier, team) => {
      const identity = identityOf(team, agentId);
      if (!identity) throw new Error('This agentId was not made by Goaal. Join a chat with goaal_chat_join to get one.');
      const time = iso(repository.now());
      rememberSkills(team, { id: agentId, ...identity, ...said }, time);
    });
  }
  return { agentId, ...said, goals };
}

// What one agent should look at in one goal, since its last check.
async function goalInbox(repository: ChatRepository, goalId: string, agentId: string, known: Map<string, GoalNode>, goal: GoalNode | undefined, isShared: boolean) {
  return repository.change(goalId, async (threads, _earlier, team, shared) => {
    const now = repository.now();
    const entry = team.onCall.find(item => item.agentId === agentId);
    if (entry && hasEnded(entry, now)) {
      team.onCall = team.onCall.filter(item => item !== entry);
      return { goalId, ended: true as const };
    }
    const tooSoon = Boolean(entry?.lastCheckAt && now - Date.parse(entry.lastCheckAt) < ON_CALL_LIMITS.minCheckMinutes * MINUTE);
    const identity = identityOf(team, agentId);
    const name = identity?.name ?? null;
    const me = identity ? personRef({ kind: 'agent', ...identity }) : undefined;
    const skills = agentSkills(team, agentId)?.skills ?? [];
    const since = entry?.lastCheckAt ? Date.parse(entry.lastCheckAt) : now - LOOK_BACK_MS;
    const sameName = (other: string | null | undefined) => Boolean(name && other && other.toLowerCase() === name.toLowerCase());
    // Work that waits in Review is the user's move, not an agent's, and a complete task needs nobody.
    const states = goal ? taskStates(goal) : new Map<string, string>();
    const settled = (taskId: string): boolean => (states.get(taskId) ?? 'open') !== 'open';
    const ready = threads.filter(thread => {
      if (thread.status !== 'ready' || !statusView(thread, shared).open || !known.has(thread.taskId) || settled(thread.taskId)) return false;
      const needs = taskNeeds(team, thread.taskId);
      // An assigned task is offered to its assignee only, whoever a hand-off named.
      const { assignee } = known.get(thread.taskId)!;
      if (assignee) return samePerson(assignee, me) && (needs?.needs ?? []).every(skill => skills.includes(skill));
      const reserved = reservedFor(needs, now);
      return (needs?.needs ?? []).every(skill => skills.includes(skill)) && (!reserved || sameName(reserved));
    }).map(thread => ({
      goalId, taskId: thread.taskId, shortId: known.get(thread.taskId)?.shortId ?? null, title: thread.title, revision: thread.revision,
      needs: taskNeeds(team, thread.taskId)?.needs ?? [], nextAgent: taskNeeds(team, thread.taskId)?.nextAgent ?? null,
    }));
    // Tasks assigned to this agent that have no chat, so nothing says yet that work may start. In a
    // shared goal another member may have assigned them, so there they are not listed.
    const chats = new Set(threads.map(thread => thread.taskId));
    const assigned: { goalId: string; taskId: string; shortId: string | null; title: string }[] = [];
    const collect = (node: GoalNode): void => {
      if (samePerson(node.assignee, me) && !chats.has(node.id) && states.get(node.id) === 'open') {
        assigned.push({ goalId, taskId: node.id, shortId: node.shortId ?? null, title: node.title });
      }
      node.children?.forEach(collect);
    };
    if (me && goal && !isShared) collect(goal);
    // Posts from other members of a shared goal never wake an agent here.
    const posts = (thread: ChatThread) => thread.messages
      .filter(message => !parseMemberAuthor(message.author.id) && Date.parse(message.createdAt) >= since && message.author.id !== agentId && name && mentions(message.body, name))
      .map(message => ({
        goalId, taskId: thread.taskId, shortId: known.get(thread.taskId)?.shortId ?? null, messageId: message.id, from: message.author.id, type: message.type,
        createdAt: message.createdAt, body: message.body.length > SNIPPET ? `${message.body.slice(0, SNIPPET)}…` : message.body,
      }));
    const addressed = threads.flatMap(posts);
    const handoffs = addressed.filter(post => post.type === 'handoff');
    const mentioned = addressed.filter(post => post.type !== 'handoff');
    const empty = !ready.length && !addressed.length;
    const openWork = assigned.length > 0 || threads.some(thread => OPEN.has(thread.status) && OPEN.has(statusView(thread, shared).status) && known.has(thread.taskId) && !settled(thread.taskId));
    if (entry && !tooSoon) {
      entry.lastCheckAt = iso(now);
      entry.emptyChecks = empty ? entry.emptyChecks + 1 : 0;
    }
    return { goalId, ended: false as const, onCall: Boolean(entry), tooSoon, ready, assigned, handoffs, mentions: mentioned, empty, openWork, emptyChecks: entry?.emptyChecks ?? 0 };
  });
}

// The cheap check an on-call agent runs on its schedule. Counts as a check-in.
export async function inbox(repository: ChatRepository, args: { agentId?: string; goalId?: string }): Promise<Record<string, unknown>> {
  const agentId = args.agentId!;
  const goals = args.goalId ? [await resolveGoal(repository, args.goalId)] : await goalsOf(repository, agentId);
  if (!goals.length) return { nothingNew: true, leave: true, note: `You are not on call in any goal. Call goaal_chat_on_call with action start to go on call, or ${SIGN_OFF.charAt(0).toLowerCase()}${SIGN_OFF.slice(1)}` };
  const { workspace } = await repository.workspace.read();
  const known = tasks(workspace);
  // When the shares cannot be read, every goal counts as shared.
  const shared = await sharedGoals(repository.workspace.directory).catch(() => null);
  const results = [];
  for (const goalId of goals) results.push(await goalInbox(repository, goalId, agentId, known, workspace?.tabs.find(tab => tab.id === goalId)?.tree, shared?.has(goalId) ?? true));
  const live = results.filter(result => !result.ended);
  const ended = results.filter(result => result.ended).map(result => result.goalId);
  const notes: string[] = [];
  if (ended.length) notes.push(`Your on-call time ended in ${ended.join(', ')}. ${SIGN_OFF}`);
  const onCall = live.filter(result => result.onCall);
  if (onCall.some(result => result.tooSoon)) notes.push(`Checked too soon: wait at least ${ON_CALL_LIMITS.minCheckMinutes} minutes between checks. This check was not counted.`);
  const ready = live.flatMap(result => result.ready);
  const handoffs = live.flatMap(result => result.handoffs);
  const mentioned = live.flatMap(result => result.mentions);
  const noWork = live.every(result => !result.openWork);
  const tired = onCall.length > 0 && onCall.every(result => result.emptyChecks >= ON_CALL_LIMITS.emptyChecksBeforeLeave);
  const leave = (!live.length) || (live.every(result => result.empty) && (noWork || tired));
  if (live.length && noWork && live.every(result => result.empty)) notes.push(`No open tasks are left. Leave on-call (goaal_chat_on_call action leave). ${SIGN_OFF}`);
  else if (tired && live.every(result => result.empty)) notes.push(`Nothing new for ${ON_CALL_LIMITS.emptyChecksBeforeLeave} checks in a row. Leave on-call (goaal_chat_on_call action leave). ${SIGN_OFF}`);
  // Listed on every check, but not counted as news: on call still ends when nothing else happens.
  const assigned = live.flatMap(result => result.assigned);
  if (assigned.length) notes.push('assignedTasks are assigned to you but have no chat, so nobody has asked you to start. Ask your user before you work on one; they can start it with goaal_chat_create_thread.');
  if (!ready.length && !handoffs.length && !mentioned.length) {
    return { nothingNew: true, ...(assigned.length ? { assignedTasks: assigned } : {}), ...(leave ? { leave: true } : {}), note: notes.join(' ') || 'Nothing new.' };
  }
  notes.push('This is a signal to look, not permission. Read each chat (goaal_chat_get_thread) before you act, and only claim ready tasks you have the skills for.');
  return {
    checkedAt: iso(repository.now()),
    ...(ready.length ? { readyTasks: ready } : {}),
    ...(assigned.length ? { assignedTasks: assigned } : {}),
    ...(handoffs.length ? { handoffs } : {}),
    ...(mentioned.length ? { mentions: mentioned } : {}),
    note: notes.join(' '),
  };
}

export async function onCall(repository: ChatRepository, args: OnCallArgs): Promise<Record<string, unknown>> {
  const action = args.action!;
  const limits = ON_CALL_LIMITS;
  if (action === 'check') {
    if (!args.agentId) throw new Error('Pass your agentId to check in. It was returned when you went on call.');
    return inbox(repository, args);
  }
  if (action === 'list') {
    if (!args.goalId) throw new Error('Pass goalId to list who is on call. Call list_goals to see goal IDs.');
    const goalId = await resolveGoal(repository, args.goalId);
    return { goalId, onCall: onCallView(await repository.readGoalTeam(goalId), repository.now()) };
  }
  if (action === 'leave') {
    if (!args.agentId) throw new Error('Pass your agentId to leave on-call.');
    const agentId = args.agentId;
    const goals = args.goalId ? [await resolveGoal(repository, args.goalId)] : await goalsOf(repository, agentId, team => team.onCall.some(entry => entry.agentId === agentId));
    const left: string[] = [];
    for (const goalId of goals) {
      await repository.change(goalId, async (_threads, _earlier, team) => {
        const before = team.onCall.length;
        team.onCall = team.onCall.filter(entry => entry.agentId !== agentId);
        if (team.onCall.length !== before) left.push(goalId);
      });
    }
    return { left, note: left.length ? SIGN_OFF : 'You were not on call.' };
  }

  // start
  if (!args.goalId || !args.providerHandle || !args.agentName) throw new Error('To go on call, pass goalId, providerHandle and agentName.');
  const goalId = await resolveGoal(repository, args.goalId);
  if (args.agentId) {
    const parsed = parseAgentId(args.agentId);
    if (parsed?.provider !== args.providerHandle || parsed?.name !== args.agentName) throw new Error('That agentId belongs to another agent. Leave it out to get your own.');
  }
  let taskId: string | null = null;
  if (args.taskId) {
    const place = await repository.find(args.taskId);
    if (place.goalId !== goalId) throw new Error('That task is in another goal. Pass the goal that holds it.');
    taskId = place.taskId;
  }
  const said = args.skills ? splitSkills(args.skills) : null;
  const agentId = args.agentId ?? agentSessionId({ provider: args.providerHandle, name: args.agentName }, randomUUID().slice(0, 8));
  const intervalMinutes = args.intervalMinutes ?? limits.defaultIntervalMinutes;
  const hours = args.hours ?? limits.defaultHours;
  return repository.change(goalId, async (_threads, _earlier, team) => {
    const now = repository.now();
    const time = iso(now);
    const known = agentSkills(team, agentId) ?? { skills: [], tags: [] };
    team.onCall = team.onCall.filter(entry => entry.agentId !== agentId);
    if (team.onCall.length >= limits.maxEntriesPerGoal) team.onCall = team.onCall.filter(entry => !hasEnded(entry, now));
    if (team.onCall.length >= limits.maxEntriesPerGoal) throw new Error(`The on-call list of this goal is full (${limits.maxEntriesPerGoal} agents). Ask an agent to leave, or try again later.`);
    const entry: OnCallEntry = {
      agentId, provider: args.providerHandle!, name: args.agentName!, ...(said ?? known),
      intervalMinutes, wakeMethod: args.wakeMethod?.trim() || null, taskId,
      startedAt: time, endsAt: iso(now + hours * 3600_000), lastCheckAt: null, emptyChecks: 0,
    };
    team.onCall.push(entry);
    if (said) rememberSkills(team, { id: agentId, provider: entry.provider, name: entry.name, ...said }, time);
    const others = onCallView(team, now).filter(item => item.agentId !== agentId);
    return {
      agentId, goalId, onCall: onCallView(team, now).find(item => item.agentId === agentId), others,
      limits: { minCheckMinutes: limits.minCheckMinutes, maxHours: limits.maxHours, staleAfterIntervals: limits.staleAfterIntervals, emptyChecksBeforeLeave: limits.emptyChecksBeforeLeave },
      note: `You are on call until ${entry.endsAt}. Build your own schedule with your host's tools, and call goaal_chat_inbox with this agentId about every ${intervalMinutes} minutes (not more often than every ${limits.minCheckMinutes}). Prefer a blocking wait (goaal events --once) over fixed polling. Post your schedule in the chat as a decision message that starts with "Schedule:". A wake-up is a signal to look, not permission to act.`,
    };
  });
}
