// Short, human-friendly task IDs such as id_12, shared by the app, CLI, and MCP server.
// Each node keeps its long internal `id` (used for syncing and merging); `shortId` is a
// workspace-wide alias that is easy to read, type, and copy.
import type { GoalNode, Workspace } from './types.ts';

const LOCAL_ID = /^id_(\d+)$/i;
const SHARED_ID = /^G[A-Z0-9]{3}-[A-Z0-9]{10}$/i;

// FNV-1a over permanent ASCII node IDs. This format is part of the link protocol.
// Neither tab IDs nor local counters agree across devices. The root node ID does.
function code(value: string, length: number): string {
    let hash = 14695981039346656037n;
    for (let i = 0; i < value.length; i++) {
        hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 1099511628211n);
    }
    return hash.toString(36).toUpperCase().padStart(length, '0').slice(-length);
}

export function isSharedId(value: string): boolean {
    return SHARED_ID.test(value);
}

// Internal tab and node IDs end up in HTML attributes and file names, so keep them plain.
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function isSafeId(value: unknown): value is string {
    return typeof value === 'string' && SAFE_ID.test(value);
}

function eachNode(workspace: Workspace | null | undefined, visit: (node: GoalNode, root: GoalNode) => void): void {
    const walk = (node: GoalNode | undefined, root: GoalNode): void => {
        if (!node || typeof node !== 'object') return;
        visit(node, root);
        for (const child of node.children || []) walk(child, root);
    };
    for (const tab of workspace?.tabs || []) walk(tab.tree, tab.tree);
}

export function isShortId(value: unknown): value is string {
    return typeof value === 'string' && (LOCAL_ID.test(value.trim()) || isSharedId(value.trim()));
}

export function matchesShortId(node: GoalNode, lowerCaseId: string): boolean {
    return node.shortId?.toLowerCase() === lowerCaseId || node.localId === lowerCaseId;
}

// Keep old workspace numbers reserved for existing links. A newly joined goal
// and new shared tasks need no local numbers, even when created offline.
export function assignShortIds(workspace: Workspace): boolean {
    const seen = new Set<number>();
    const shared = new Set<string>();
    const needs: GoalNode[] = [];
    let changed = false;
    let max = 0;
    let prefix = '';
    eachNode(workspace, (node, root) => {
        const isShared = root.sharedIds === true;
        if (!isShared && node.localId !== undefined) {
            delete node.localId;
            changed = true;
        }
        const old = isShared ? node.localId ?? node.shortId : node.shortId;
        const match = typeof old === 'string' && old.match(LOCAL_ID);
        const number = match ? Number(match[1]) : NaN;
        let localId: string | undefined;
        if (Number.isSafeInteger(number) && number > 0 && !seen.has(number)) {
            seen.add(number);
            localId = `id_${number}`;
            max = Math.max(max, number);
        }
        if (isShared) {
            if (root === node) prefix = 'G' + code(root.id, 3);
            const id = `${prefix}-${code(node.id, 10)}`;
            // Never let a reference silently target a different task.
            if (shared.has(id)) throw new Error(`Duplicate shared task ID: ${id}`);
            shared.add(id);
            if (node.shortId !== id || node.localId !== localId) changed = true;
            node.shortId = id;
            if (localId) node.localId = localId;
            else if (node.localId !== undefined) delete node.localId;
        } else if (localId) {
            node.shortId = localId;
        } else {
            needs.push(node);
        }
    });
    for (const node of needs) node.shortId = `id_${++max}`;
    return changed || needs.length > 0;
}

// Turn a short ID (id_12) into the node's internal ID. Other values pass through unchanged.
export function resolveNodeId<T>(workspace: Workspace, value: T): T | string {
    if (!isShortId(value)) return value;
    const wanted = value.trim().toLowerCase();
    let found: string | null = null;
    eachNode(workspace, (node) => {
        if (!found && matchesShortId(node, wanted)) found = node.id;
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
