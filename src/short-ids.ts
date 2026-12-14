// Short, human-friendly task IDs such as id_12, shared by the app, CLI, and MCP server.
// Each node keeps its long internal `id` (used for syncing and merging); `shortId` is a
// workspace-wide alias that is easy to read, type, and copy.
import type { GoalNode, Workspace } from './types.ts';

const SHORT_ID = /^id_(\d+)$/i;
// Internal tab and node IDs end up in HTML attributes and file names, so keep them plain.
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function isSafeId(value: unknown): value is string {
    return typeof value === 'string' && SAFE_ID.test(value);
}

function eachNode(workspace: Workspace | null | undefined, visit: (node: GoalNode) => void): void {
    const walk = (node: GoalNode | undefined): void => {
        if (!node || typeof node !== 'object') return;
        visit(node);
        for (const child of node.children || []) walk(child);
    };
    for (const tab of workspace?.tabs || []) walk(tab.tree);
}

export function isShortId(value: unknown): value is string {
    return typeof value === 'string' && SHORT_ID.test(value.trim());
}

// Give every node a unique short ID. The first node holding a number keeps it; nodes
// without one, or with a duplicate from concurrent offline edits, get the next free number.
// Returns true when anything changed.
export function assignShortIds(workspace: Workspace): boolean {
    const seen = new Set<number>();
    const needs: GoalNode[] = [];
    let max = 0;
    eachNode(workspace, (node) => {
        const match = typeof node.shortId === 'string' && node.shortId.match(SHORT_ID);
        const number = match ? Number(match[1]) : NaN;
        if (Number.isSafeInteger(number) && number > 0 && !seen.has(number)) {
            seen.add(number);
            node.shortId = `id_${number}`;
            max = Math.max(max, number);
        } else {
            needs.push(node);
        }
    });
    for (const node of needs) node.shortId = `id_${++max}`;
    return needs.length > 0;
}

// Turn a short ID (id_12) into the node's internal ID. Other values pass through unchanged.
export function resolveNodeId<T>(workspace: Workspace, value: T): T | string {
    if (!isShortId(value)) return value;
    const wanted = value.trim().toLowerCase();
    let found: string | null = null;
    eachNode(workspace, (node) => {
        if (!found && node.shortId?.toLowerCase() === wanted) found = node.id;
    });
    if (!found) throw new Error(`Task not found: ${value}`);
    return found;
}

// A goal can be named by its tab ID, or by the short ID of any task inside it.
export function resolveTabId<T>(workspace: Workspace, value: T): T | string {
    if (!isShortId(value)) return value;
    const nodeId = resolveNodeId(workspace, value);
    const contains = (node: GoalNode): boolean => node.id === nodeId || (node.children || []).some(contains);
    return workspace.tabs.find((tab) => contains(tab.tree))?.id ?? value;
}

// Arguments that may name a goal, task, or parent by short ID.
export interface IdArgs {
    tabId?: unknown;
    nodeId?: unknown;
    parentId?: unknown;
}

// Returns a copy of args with any short IDs replaced by internal IDs. String fields stay strings.
export function resolveIdArgs<T extends IdArgs>(workspace: Workspace, args?: T): T {
    const resolved: IdArgs = { ...args };
    if (resolved.tabId) resolved.tabId = resolveTabId(workspace, resolved.tabId);
    if (resolved.nodeId) resolved.nodeId = resolveNodeId(workspace, resolved.nodeId);
    if (resolved.parentId) resolved.parentId = resolveNodeId(workspace, resolved.parentId);
    return resolved as T;
}
