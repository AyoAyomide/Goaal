import { apiFetch } from '../local-api.ts';
import { personLabel } from '../../../server/src/shared/task-people.ts';
import { STATE_LABELS, taskStates, usesReview } from '../../../server/src/shared/task-state.ts';
import type { GoalNode, GoalPreview, GoalVersion } from '../../../server/src/shared/types.ts';
import { same } from './history.ts';

export async function loadHistory<T extends GoalPreview | { versions: GoalVersion[] }>(goalId: string, version?: string): Promise<T> {
    const query = new URLSearchParams({ goalId });
    if (version) query.set('version', version);
    const response = await apiFetch('/api/goal-history?' + query, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) {
        throw new Error(version ? 'This version is no longer available.' : 'Update Goaal on this computer to use goal history.');
    }
    if (!response.ok) throw new Error('Could not load goal history. Please try again.');
    return response.json();
}

interface Row {
    node: GoalNode;
    depth: number;
    parent?: GoalNode;
    position: number;
}

const ruleList = (node: { rules?: { text: string }[] }): string => (node.rules ?? []).map(rule => rule.text).join('\n');

export function treeRows(tree: GoalNode): Row[] {
    const rows: Row[] = [];
    function visit(node: GoalNode, depth: number, position: number, parent?: GoalNode): void {
        rows.push({ node, depth, position, parent });
        node.children?.forEach((child, index) => visit(child, depth + 1, index + 1, node));
    }
    visit(tree, 0, 1);
    return rows;
}

export interface GoalChange {
    id: string;
    kind: 'Bring back' | 'Remove' | 'Move' | 'Edit';
    title: string;
    details: { label: string; before: string; after: string }[];
}

const location = (row: Row): string => row.parent ? row.parent.title + ' · #' + row.position : 'Goal';
const files = (node: GoalNode): string => node.attachments?.map(file => file.name).join(', ') || 'None';

// Describe the result of restoring the selected version, from today's tree to the earlier one.
export function goalChanges(current: GoalNode, earlier: GoalNode): GoalChange[] {
    const before = new Map(treeRows(current).map(row => [row.node.id, row]));
    const after = new Map(treeRows(earlier).map(row => [row.node.id, row]));
    const [statesNow, statesThen] = [taskStates(current), taskStates(earlier)];
    const changes: GoalChange[] = [];
    // Ignore shifts caused only by inserting/removing siblings.
    function siblingRanks(rows: Map<string, Row>, other: Map<string, Row>) {
        const counts = new Map<string, number>();
        const ranks = new Map<string, number>();
        for (const { node, parent } of rows.values()) {
            if (!parent || other.get(node.id)?.parent?.id !== parent.id) continue;
            const rank = (counts.get(parent.id) ?? 0) + 1;
            counts.set(parent.id, rank);
            ranks.set(node.id, rank);
        }
        return ranks;
    }
    const oldRanks = siblingRanks(before, after);
    const newRanks = siblingRanks(after, before);
    for (const [id, target] of after) {
        const source = before.get(id);
        const b = target.node;
        const details: GoalChange['details'] = [];
        if (!source) {
            changes.push({ id, title: b.title, kind: 'Bring back', details: [{ label: 'Under', before: '', after: location(target) }] });
            continue;
        }
        const a = source.node;
        const moved = source.parent?.id !== target.parent?.id || oldRanks.get(id) !== newRanks.get(id);
        if (moved) details.push({ label: 'Location', before: location(source), after: location(target) });
        if (a.title !== b.title) details.push({ label: 'Title', before: a.title, after: b.title });
        if ((a.notes ?? '') !== (b.notes ?? '')) details.push({ label: 'Notes', before: a.notes || 'None', after: b.notes || 'None' });
        const [now, then] = [statesNow.get(id)!, statesThen.get(id)!];
        if (now !== then) details.push({ label: 'Status', before: STATE_LABELS[now], after: STATE_LABELS[then] });
        if (usesReview(a) !== usesReview(b)) details.push({ label: 'Allow Review', before: usesReview(a) ? 'On' : 'Off', after: usesReview(b) ? 'On' : 'Off' });
        if (a.assignee !== b.assignee) details.push({ label: 'Assigned to', before: a.assignee ? personLabel(a.assignee) : 'Nobody', after: b.assignee ? personLabel(b.assignee) : 'Nobody' });
        if (ruleList(a) !== ruleList(b)) details.push({ label: 'Rules', before: ruleList(a) || 'None', after: ruleList(b) || 'None' });
        if ((a.deadline ?? null) !== (b.deadline ?? null)) details.push({ label: 'Deadline', before: a.deadline || 'None', after: b.deadline || 'None' });
        if (!same(a.attachments ?? [], b.attachments ?? [])) details.push({ label: 'Files', before: files(a), after: files(b) });
        if (!!a.collapsed !== !!b.collapsed) details.push({ label: 'Branch', before: a.collapsed ? 'Closed' : 'Open', after: b.collapsed ? 'Closed' : 'Open' });
        if (details.length) changes.push({ id, title: a.title, kind: moved ? 'Move' : 'Edit', details });
    }
    for (const [id, row] of before) {
        if (!after.has(id)) changes.push({ id, title: row.node.title, kind: 'Remove', details: [{ label: 'From', before: location(row), after: '' }] });
    }
    return changes;
}
