// The chats of one goal, as the web app shows them. Lease IDs (which let an agent act as the
// chat's owner) and local folder paths are left out.
import { parseAgentId, parseMemberAuthor } from '../shared/agent-identity.ts';
import type { ChatHistory, GoalNode, TaskWorkState } from '../shared/types.ts';
import { hasChat } from './chat-schema.ts';
import type { createChatRepository } from './chat-repository.ts';
import { memberOf, startedByMember, statusView } from './chat-shared.ts';
import { chatAgents, emptyTeam, missingSkills, onCallView, taskNeeds, teamRevision } from './chat-team.ts';
import type { WorkspaceRepository } from './workspace-repository.ts';

// Who works on the goal's tasks, with or without a chat. Finished and cancelled work is left out.
export async function goalWork(chats: ReturnType<typeof createChatRepository>, goalId: string): Promise<TaskWorkState[]> {
  const threads = await chats.readGoal(goalId);
  const shared = await chats.readGoalShared(goalId);
  return threads.flatMap(thread => {
    const status = hasChat(thread) ? statusView(thread, shared).status : thread.status;
    if (status === 'done' || status === 'cancelled') return [];
    // Another member's agent has no claim here; its name is in the chat.
    if (status === 'in_progress' && !thread.lease) return [];
    const { lease } = thread;
    return [{ taskId: thread.taskId, status, agent: lease ? parseAgentId(lease.agentId)?.name ?? lease.agentId : null, active: Boolean(lease && Date.parse(lease.expiresAt) > chats.now()) }];
  });
}

// Without a goal, the history is empty.
export async function readChatHistory(chats: ReturnType<typeof createChatRepository>, repository: WorkspaceRepository, goalId: string | undefined): Promise<ChatHistory> {
  const threads = goalId ? (await chats.readGoal(goalId)).filter(hasChat) : [];
  const team = goalId ? await chats.readGoalTeam(goalId) : emptyTeam('none');
  const shared = await chats.readGoalShared(goalId ?? 'none');
  const tasks = new Set<string>();
  const collect = (node: GoalNode): void => { tasks.add(node.id); node.children?.forEach(collect); };
  for (const tab of (await repository.read()).workspace?.tabs ?? []) if (tab.id === goalId) collect(tab.tree);
  const now = chats.now();
  return {
    // All parts only ever grow, so this changes with every message, change of state, change
    // of the team file, and on-call entry that turns stale or ends.
    revision: threads.reduce((sum, thread) => sum + thread.revision + thread.messages.length, 0) + teamRevision(team, now) + shared.revision,
    threads: threads
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(thread => ({
        id: thread.id, taskId: thread.taskId, title: thread.title, status: statusView(thread, shared).status, updatedAt: thread.updatedAt,
        messages: thread.messages.map(({ id, author, type, createdAt, replyTo, body }) => {
          const from = parseMemberAuthor(author.id);
          return { id, author, type, createdAt, replyTo: replyTo ?? null, body, ...(from ? { member: memberOf(shared, from.memberId) } : {}) };
        }),
        needs: taskNeeds(team, thread.taskId)?.needs ?? [],
        missingSkills: missingSkills(team, thread, now),
        agents: chatAgents(team, thread),
        ...(startedByMember(thread) ? { startedBy: memberOf(shared, startedByMember(thread)!) } : {}),
        ...(statusView(thread, shared).needsUserOk ? { needsUserOk: true } : {}),
        ...(shared.tasks.some(task => task.taskId === thread.taskId && task.trimmed) ? { trimmed: true } : {}),
        ...(tasks.has(thread.taskId) ? {} : { taskDeleted: true }),
      })),
    onCall: onCallView(team, now),
  };
}
