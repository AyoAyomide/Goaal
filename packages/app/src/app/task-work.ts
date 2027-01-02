// Who is working on the tasks of the active goal right now, read from GET /api/work.
//   workLabel(taskId)     { text, title, kind } for the task's card; null when there is nothing to say
//   brokenRules(taskId)   the same, for a finished task whose agent did not follow a rule
//   ruleAnswer(taskId, ruleId)  how the agent that finished it answered a rule
//   startTaskWork()       keeps it up to date while the page is visible
import { reactive, watch } from 'vue';
import type { RuleAnswer, TaskWorkState } from '../../../server/src/shared/types.ts';
import { apiFetch, pollEvery } from '../local-api.ts';
import { newsOf, untilNews } from '../news.ts';
import { activeTab } from './store.ts';

const POLL_MS = 4000;
const current = reactive(new Map<string, TaskWorkState>());

export interface WorkLabel { text: string; title: string; kind: 'working' | 'waiting' | 'stuck'; agent?: string | null }

export function workLabel(taskId: string): WorkLabel | null {
    const work = current.get(taskId);
    if (!work) return null;
    const { status, agent, active } = work;
    if (status === 'in_progress') {
        return active
            ? { text: `${agent} is working`, title: `${agent} is working on this task now`, kind: 'working', agent }
            : { text: `${agent} stopped`, title: `${agent} started this task but is no longer active. Another agent can continue it.`, kind: 'stuck', agent };
    }
    if (status === 'blocked') return { text: 'Blocked', title: 'Something must be solved before an agent can continue', kind: 'stuck' };
    if (status === 'paused') return { text: 'Paused', title: 'Work on this task is paused', kind: 'waiting' };
    if (status === 'ready') return { text: 'Ready', title: 'Waiting for an agent to start or continue', kind: 'waiting' };
    return null;
}

export function brokenRules(taskId: string): WorkLabel | null {
    const broken = current.get(taskId)?.rules?.filter(rule => !rule.followed) ?? [];
    if (!broken.length) return null;
    return {
        text: broken.length === 1 ? 'Rule not followed' : `${broken.length} rules not followed`,
        title: broken.map(rule => `${rule.text}: ${rule.note}`).join('\n'), kind: 'stuck',
    };
}

export const ruleAnswer = (taskId: string, ruleId: string): RuleAnswer | undefined => current.get(taskId)?.rules?.find(rule => rule.ruleId === ruleId);

function show(list: TaskWorkState[]): void {
    const found = new Set(list.map(item => item.taskId));
    for (const id of current.keys()) if (!found.has(id)) current.delete(id);
    for (const item of list) current.set(item.taskId, item);
}

async function follow(goalId: string, isCurrent: () => boolean): Promise<void> {
    while (isCurrent()) {
        const asked = newsOf.chats(goalId);
        // When an agent that works now counts as gone, if it says nothing more.
        let lookAgainAt = Infinity;
        let isDone = false;
        if (!document.hidden) {
            try {
                const response = await apiFetch(`/api/work?goalId=${encodeURIComponent(goalId)}`);
                // An older goaal on this computer does not have it.
                if (response.status === 404) return;
                const { work, lookAgainMs } = await response.json() as { work?: TaskWorkState[]; lookAgainMs?: number | null };
                if (lookAgainMs) lookAgainAt = Date.now() + lookAgainMs;
                if (isCurrent() && response.ok && Array.isArray(work)) show(work);
                isDone = response.ok;
            } catch { /* Offline: the cards keep what was last known until the next answer. */ }
        }
        await untilNews(waited => !isCurrent() || (!document.hidden && (newsOf.chats(goalId) !== asked || (waited && !isDone) || Date.now() >= lookAgainAt)), pollEvery(POLL_MS));
    }
}

export function startTaskWork(): void {
    watch(() => activeTab.value.id, (goalId, _previous, onCleanup) => {
        let isCurrent = true;
        onCleanup(() => { isCurrent = false; });
        current.clear();
        // No goals.
        if (!goalId) return;
        void follow(goalId, () => isCurrent);
    }, { immediate: true });
}
