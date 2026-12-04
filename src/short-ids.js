// Short, human-friendly task IDs such as id_12, shared by the app, CLI, and MCP server.
// Each node keeps its long internal `id` (used for syncing and merging); `shortId` is a
// workspace-wide alias that is easy to read, type, and copy.
const SHORT_ID = /^id_(\d+)$/i;

function eachNode(workspace, visit) {
    const walk = (node) => {
        if (!node || typeof node !== 'object') return;
        visit(node);
        for (const child of node.children || []) walk(child);
    };
    for (const tab of workspace?.tabs || []) walk(tab.tree);
}

export function isShortId(value) {
    return typeof value === 'string' && SHORT_ID.test(value.trim());
}

// Give every node a unique short ID. The first node holding a number keeps it; nodes
// without one, or with a duplicate from concurrent offline edits, get the next free number.
// Returns true when anything changed.
export function assignShortIds(workspace) {
    const seen = new Set();
    const needs = [];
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
export function resolveNodeId(workspace, value) {
    if (!isShortId(value)) return value;
    const wanted = value.trim().toLowerCase();
    let found = null;
    eachNode(workspace, (node) => {
        if (!found && node.shortId?.toLowerCase() === wanted) found = node.id;
    });
    if (!found) throw new Error(`Task not found: ${value}`);
    return found;
}

// A goal can be named by its tab ID, or by the short ID of any task inside it.
export function resolveTabId(workspace, value) {
    if (!isShortId(value)) return value;
    const nodeId = resolveNodeId(workspace, value);
    const contains = (node) => node.id === nodeId || (node.children || []).some(contains);
    return workspace.tabs.find((tab) => contains(tab.tree))?.id ?? value;
}

export function resolveIdArgs(workspace, args = {}) {
    const resolved = { ...args };
    if (resolved.tabId) resolved.tabId = resolveTabId(workspace, resolved.tabId);
    if (resolved.nodeId) resolved.nodeId = resolveNodeId(workspace, resolved.nodeId);
    if (resolved.parentId) resolved.parentId = resolveNodeId(workspace, resolved.parentId);
    return resolved;
}
