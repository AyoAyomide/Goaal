// The chats of one goal, as the web app shows them. Lease IDs (which let an agent act as the
// chat's owner) and local folder paths are left out.
import { parseAnyAgent, parseMemberAuthor } from '../shared/agent-identity.ts';
import type { ChatHistory, GoalNode, TaskWorkState } from '../shared/types.ts';
import { hasChat } from './chat-schema.ts';
import { isOwn } from './chat-post.ts';
import type { ChatRepository } from './chat-repository.ts';
import { emptyShared, isOnlyTalk, memberOf, startedByMember, statusView } from './chat-shared.ts';
import { chatAgents, emptyTeam, missingSkills, nextOnCallChange, onCallView, taskNeeds, teamRevision } from './chat-team.ts';
import type { GoalRepository } from './goal-rules.ts';
import type { MessagePage } from './sqlite/chat-tables.ts';

// Who works on the goal's tasks, with or without a chat. Finished work is only there when it
// answered rules; cancelled work is left out. `lookAgainMs`: after this, an agent that says nothing counts as gone.
export async function goalWork(chats: ChatRepository, goalId: string): Promise<{ work: TaskWorkState[]; lookAgainMs: number | null }> {
  const threads = await chats.readGoal(goalId);
  const shared = await chats.readGoalShared(goalId);
  const now = chats.now();
  const ends = threads.map(({ lease }) => lease ? Date.parse(lease.expiresAt) - now : 0).filter(ms => ms > 0);
  const work = threads.flatMap((thread): TaskWorkState[] => {
    if (isOnlyTalk(thread, shared)) return [];
    const status = hasChat(thread) ? statusView(thread, shared).status : thread.status;
    const { rules } = thread.checkpoint;
    if (status === 'done' && rules?.length) return [{ taskId: thread.taskId, status, agent: null, active: false, rules }];
    if (status === 'done' || status === 'cancelled') return [];
    // Another member's agent has no claim here; its name is in the chat.
    if (status === 'in_progress' && !thread.lease) return [];
    const { lease } = thread;
    return [{ taskId: thread.taskId, status, agent: lease ? parseAnyAgent(lease.agentId)?.name ?? lease.agentId : null, active: Boolean(lease && Date.parse(lease.expiresAt) > now) }];
  });
  return { work, lookAgainMs: ends.length ? Math.min(...ends) + 1000 : null };
}

// Which part of the history to read (see MessagePage). Bounded so a single request cannot load unbounded rows.
export type HistoryPage = Partial<MessagePage>;
export const DEFAULT_CHAT_HISTORY_LIMIT = 500;
export const MAX_CHAT_HISTORY_LIMIT = 1000;

// Without a goal, the history is empty.
export async function readChatHistory(chats: ChatRepository, repository: GoalRepository, goalId: string | undefined, { newest = DEFAULT_CHAT_HISTORY_LIMIT, ...page }: HistoryPage = {}): Promise<ChatHistory> {
  const limit = Math.min(Math.max(1, Math.floor(newest)), MAX_CHAT_HISTORY_LIMIT);
  const saved = goalId ? await chats.readPage(goalId, { newest: limit, ...page }) : null;
  const threads = saved?.threads.filter(hasChat) ?? [];
  const team = saved?.team ?? emptyTeam('none');
  const shared = saved?.shared ?? emptyShared('none');
  const tasks = new Set<string>();
  const collect = (node: GoalNode): void => { tasks.add(node.id); node.children?.forEach(collect); };
  for (const tab of (await repository.read()).workspace?.tabs ?? []) if (tab.id === goalId) collect(tab.tree);
  const now = chats.now();
  return {
    // All parts only ever grow, so this changes with every message, change of state, change
    // of the team file, and on-call entry that turns stale or ends.
    revision: threads.reduce((sum, thread) => sum + thread.revision + (saved!.totals.get(thread.taskId) ?? 0), 0) + teamRevision(team, now) + shared.revision,
    threads: threads
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(thread => ({
        id: thread.id, taskId: thread.taskId, title: thread.title, status: statusView(thread, shared).status, updatedAt: thread.updatedAt,
        messages: thread.messages.map(({ id, clientRequestId, author, type, createdAt, replyTo, body }) => {
          const from = parseMemberAuthor(author.id);
          return { id, author, type, createdAt, replyTo: replyTo ?? null, body, replies: saved!.replies.get(id) ?? 0, ...(from ? { member: memberOf(shared, from.memberId) } : {}), ...(isOwn(author) ? { sentAs: clientRequestId } : {}) };
        }),
        needs: taskNeeds(team, thread.taskId)?.needs ?? [],
        missingSkills: missingSkills(team, thread, now),
        agents: chatAgents(team, thread),
        ...(startedByMember(thread) ? { startedBy: memberOf(shared, startedByMember(thread)!) } : {}),
        ...(statusView(thread, shared).needsUserOk ? { needsUserOk: true } : {}),
        ...(shared.tasks.some(task => task.taskId === thread.taskId && task.trimmed) ? { trimmed: true } : {}),
        ...(tasks.has(thread.taskId) ? {} : { taskDeleted: true }),
      })),
    found: [...saved?.found ?? []],
    more: saved?.more ?? false,
    onCall: onCallView(team, now),
    lookAgainMs: nextOnCallChange(team, now),
  };
}
