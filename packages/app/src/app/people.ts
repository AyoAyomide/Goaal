// The people and agents a task can be assigned to, for the picker in the task editor.
//   me(goalId)            you, as task-people.ts writes it; null when you have set no name
//   peopleFor(goalId)     everyone known in this goal, you first
//   loadPeople(goalId)    asks this computer for the goal's chat agents and shared members
//   loadAgents(goalId), agentsFor(goalId, members)  the agents on this goal, for the Members dialog
//   personAvatar(ref)     { initials, color } as in the chat panel
import { reactive } from 'vue';
import { parseAgentId, parseMemberAuthor } from '../../../server/src/shared/agent-identity.ts';
import { avatar } from '../chat-posts.ts';
import { apiFetch } from '../local-api.ts';
import { cleanName } from '../../../server/src/shared/member-profile.ts';
import { parsePerson, personRef, samePerson } from '../../../server/src/shared/task-people.ts';
import type { TaskPerson } from '../../../server/src/shared/task-people.ts';
import type { ShareMember } from './sharing.ts';
import type { ChatHistory, GoalNode } from '../../../server/src/shared/types.ts';
import { listShareMembers, memberLabel, shareFor, sharing } from './sharing.ts';
import { state } from './store.ts';

// Null when the name or provider cannot be written on a task.
function reference(kind: 'person' | 'agent', name: string, provider?: string, memberId?: string): string | null {
    const ref = personRef({ kind, name: cleanName(name), provider, memberId });
    return parsePerson(ref) ? ref : null;
}

export function me(goalId: string | undefined): string | null {
    const profile = shareFor(goalId)?.profile;
    if (profile) return reference(profile.kind, profile.name, profile.kind === 'agent' ? profile.providerHandle : undefined);
    return reference('person', sharing.status?.defaultName ?? '');
}

// Found by loadPeople, by goal.
const loaded = reactive<Record<string, string[]>>({});

async function chatPeople(goalId: string): Promise<(string | null)[]> {
    const response = await apiFetch(`/api/chats?goalId=${encodeURIComponent(goalId)}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return [];
    const { threads, onCall = [] } = await response.json() as ChatHistory;
    const found = onCall.map(entry => reference('agent', entry.name, entry.provider));
    for (const thread of threads) {
        for (const agent of thread.agents ?? []) found.push(reference('agent', agent.name, agent.provider));
        for (const { author, member } of thread.messages) {
            const from = parseMemberAuthor(author.id);
            const agent = author.kind === 'agent' ? parseAgentId(from ? from.agentId : author.id) : null;
            if (agent) found.push(reference('agent', agent.name, agent.provider, from?.memberId));
            else if (from && member?.name) found.push(reference(member.kind ?? 'person', member.name, member.providerHandle, from.memberId));
        }
    }
    return found;
}

async function sharePeople(goalId: string): Promise<(string | null)[]> {
    // Only the host may ask the relay who joined.
    if (shareFor(goalId)?.role !== 'host') return [];
    const { members } = await listShareMembers(goalId);
    return (members ?? []).map(member => reference(member.kind ?? 'person', memberLabel(member), member.providerHandle, member.memberId));
}

export async function loadPeople(goalId: string): Promise<void> {
    // Without them the picker still offers everyone on the tasks, and a typed name.
    const found = await Promise.allSettled([chatPeople(goalId), sharePeople(goalId)]);
    loaded[goalId] = found.flatMap(result => result.status === 'fulfilled' ? result.value : []).filter(ref => ref !== null);
}

// Agents that posted in this goal's chats or are on call, by goal.
const chatting = reactive<Record<string, string[]>>({});

export async function loadAgents(goalId: string): Promise<void> {
    // Without an answer, the agents on the tasks still show.
    try { chatting[goalId] = (await chatPeople(goalId)).filter(ref => ref !== null); } catch { /* keep the last ones */ }
}

// Agents on this goal's tasks and chats: yours, and those of `members`. Someone who was removed is
// not in `members`, so their agents are left out. With null, nobody knows who the members are, and
// all agents count. An agent that is a member, or you, is listed as one already.
export function agentsFor(goalId: string, members: ShareMember[] | null): TaskPerson[] {
    const found: TaskPerson[] = [];
    const own = me(goalId) ?? undefined;
    const add = (ref: string | undefined): void => {
        const person = parsePerson(ref);
        if (person?.kind !== 'agent' || samePerson(ref, own) || found.some(other => samePerson(personRef(other), ref))) return;
        const owner = members?.find(member => member.memberId === person.memberId);
        if (person.memberId && members && (!owner || (owner.kind === 'agent' && owner.name?.toLowerCase() === person.name.toLowerCase()))) return;
        found.push(person);
    };
    const walk = (node: GoalNode): void => {
        [node.assignee, ...(node.workers ?? []).map(worker => worker.id)].forEach(add);
        node.children?.forEach(walk);
    };
    const tab = state.workspace.tabs.find(one => one.id === goalId);
    if (tab) walk(tab.tree);
    chatting[goalId]?.forEach(add);
    return found;
}

export function peopleFor(goalId: string): string[] {
    const found: string[] = [];
    const add = (ref: string | null | undefined): void => {
        if (ref && parsePerson(ref) && !found.some(other => samePerson(other, ref))) found.push(ref);
    };
    add(me(goalId));
    const walk = (node: GoalNode, own: boolean): void => {
        for (const ref of [node.assignee, ...(node.workers ?? []).map(worker => worker.id)]) {
            // A member ID means something only in the goal it was shared with.
            if (own || !parsePerson(ref)?.memberId) add(ref);
        }
        node.children?.forEach(child => walk(child, own));
    };
    const tabs = state.workspace.tabs;
    for (const tab of tabs) if (tab.id === goalId) walk(tab.tree, true);
    for (const ref of loaded[goalId] ?? []) add(ref);
    for (const tab of tabs) if (tab.id !== goalId) walk(tab.tree, false);
    return found;
}

export function personAvatar(ref: string): { initials: string; color: string } {
    const person = parsePerson(ref);
    if (!person) return { initials: '?', color: 'bg-slate-500' };
    const { initials, color } = avatar(person.name, person.kind === 'agent' ? `${person.provider}:${person.name}` : person.memberId ?? person.name);
    // People are indigo, as in the share dialog.
    return { initials, color: person.kind === 'person' ? 'bg-indigo-600' : color };
}
