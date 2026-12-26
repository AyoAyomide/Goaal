// Short, human-friendly task IDs, shared by the app, CLI, and MCP server.
//
// Each goal has letters (its `code`) and each task in it a `number`: gl_kfm is a goal, gl_kfm40 is
// its task 40. Both are saved with the goal and travel with it, so all members of a shared goal see
// the same IDs. Each node also keeps its long internal `id`, which is what syncing uses.
//
// This computer never gives two goals the same letters, but a goal that someone shares can have
// the letters of one that is here. So an ID can fit two tasks: commands then refuse it and name
// the choices, and never guess. An ID a task had before is kept in `formerIds` and still finds it.
import type { GoalNode, Tab, Workspace } from './types.ts';

// No vowels, so codes spell no words, and no l, which looks like a 1.
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
const CODE = new RegExp(`^[${LETTERS}]{3,4}$`);
const SHORT_ID = new RegExp(`^gl_[${LETTERS}]{3,4}(?:[1-9]\\d{0,8})?$`);
// Earlier formats: a number of this computer's own (id_12), and the codes that Goaal 1.4.0 gave
// shared tasks (G7K2-4NX81P9J3M).
const NUMBER_ID = /^id_\d{1,15}$/;
const HASH_ID = /^g[a-z0-9]{3}-[a-z0-9]{10}$/;
const MAX_NUMBER = 999_999_999;
const MAX_FORMER_IDS = 50;

const isCode = (value: unknown): value is string => typeof value === 'string' && CODE.test(value);
const isTaskNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_NUMBER;

// FNV-1a.
function hash(value: string): bigint {
    let result = 14695981039346656037n;
    for (let i = 0; i < value.length; i++) {
        result = BigInt.asUintN(64, (result ^ BigInt(value.charCodeAt(i))) * 1099511628211n);
    }
    return result;
}

// The part of a 1.4.0 code that named the task.
export const hashPart = (nodeId: string): string => hash(nodeId).toString(36).padStart(10, '0').slice(-10);

export const isHashId = (value: string): boolean => HASH_ID.test(value.toLowerCase());

// Internal tab and node IDs end up in HTML attributes and file names, so keep them plain.
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function isSafeId(value: unknown): value is string {
    return typeof value === 'string' && SAFE_ID.test(value);
}

export function isShortId(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const id = value.trim().toLowerCase();
    return SHORT_ID.test(id) || NUMBER_ID.test(id) || HASH_ID.test(id);
}

function eachNode(tree: GoalNode | undefined, visit: (node: GoalNode) => void): void {
    if (!tree || typeof tree !== 'object') return;
    visit(tree);
    for (const child of tree.children || []) eachNode(child, visit);
}

export const formerIdsOf = (node: GoalNode): string[] =>
    (Array.isArray(node.formerIds) ? node.formerIds : []).map(item => item?.id).filter(id => typeof id === 'string');

function addFormerIds(node: GoalNode, ids: unknown[]): void {
    const known = formerIdsOf(node);
    const added = [...new Set(ids)].filter((id): id is string => typeof id === 'string' && id !== node.shortId && !known.includes(id));
    if (added.length) node.formerIds = [...known, ...added].slice(-MAX_FORMER_IDS).map(id => ({ id }));
}

// Whether a short ID (in lower case) names this task: now, before, or not at all.
export function shortIdMatch(node: GoalNode, wanted: string): 'now' | 'before' | null {
    if (node.shortId === wanted) return 'now';
    return formerIdsOf(node).includes(wanted) || (HASH_ID.test(wanted) && hashPart(node.id) === wanted.slice(5)) ? 'before' : null;
}

// Letters no goal here has or had. They come from the goal's internal ID, so the app and the
// server find the same ones before they are saved. A goal shared before it had letters gets the
// first choice even if it is taken: every member must come to the same.
function newCode(rootId: string, taken: Set<string>, shared = false): string {
    for (let attempt = 0; ; attempt++) {
        let value = hash(attempt ? `${rootId}:${attempt}` : rootId);
        let code = '';
        // 8,000 codes of three letters are plenty; four is for a workspace that somehow fills them.
        for (let i = 0; i < (attempt < 1000 ? 3 : 4); i++) {
            code += LETTERS[Number(value % 20n)];
            value /= 20n;
        }
        if (shared || !taken.has(code)) return code;
    }
}

function takenCodes(workspace: Workspace): Set<string> {
    const codes = new Set<string>();
    for (const { tree } of workspace.tabs) {
        if (isCode(tree.code)) codes.add(tree.code);
        for (const id of formerIdsOf(tree)) if (SHORT_ID.test(id)) codes.add(id.slice(3));
    }
    return codes;
}

// Whether some task in this goal has no letters or number of its own saved yet.
export function needsIds(tree: GoalNode): boolean {
    let missing = !isCode(tree.code);
    eachNode(tree, node => { missing ||= node !== tree && !isTaskNumber(node.number); });
    return missing;
}

// Gives every goal its letters and every task its number, and works out `shortId`. What a goal
// has stays as it is. A goal from before these IDs keeps its old ones in `formerIds`.
export function assignShortIds(workspace: Workspace): boolean {
    let changed = false;
    const missing = workspace.tabs.filter(({ tree }) => tree && !isCode(tree.code));
    if (missing.length) {
        changed = true;
        const taken = takenCodes(workspace);
        // Shared goals first: they can't choose.
        for (const { tree } of [...missing].sort((a, b) => Number(Boolean(b.tree.sharedIds)) - Number(Boolean(a.tree.sharedIds)))) {
            retireOldIds(tree);
            tree.code = newCode(tree.id, taken, tree.sharedIds);
            taken.add(tree.code);
        }
    }
    for (const { tree } of workspace.tabs) {
        const used = new Set<number>();
        const without: GoalNode[] = [];
        // A deleted task's number is not used again: an old message may still name that task.
        let max = lastNumberOf(tree);
        eachNode(tree, node => {
            if (node === tree) return;
            if (!isTaskNumber(node.number) || used.has(node.number)) { without.push(node); return; }
            used.add(node.number);
            max = Math.max(max, node.number);
        });
        let free = 0;
        for (const node of without) {
            changed = true;
            if (max < MAX_NUMBER) node.number = ++max;
            else {
                do free++; while (used.has(free));
                node.number = free;
                used.add(free);
            }
        }
        if (max && tree.lastNumber !== max) {
            tree.lastNumber = max;
            changed = true;
        }
        eachNode(tree, node => {
            const shortId = `gl_${tree.code}${node === tree ? '' : node.number}`;
            if (node.shortId === shortId) return;
            node.shortId = shortId;
            changed = true;
        });
    }
    return changed;
}

export const lastNumberOf = (tree: GoalNode): number => isTaskNumber(tree.lastNumber) ? tree.lastNumber : 0;

// An older copy of a goal (undo, a stale page) must not make its numbers free again.
export function keepLastNumber(tree: GoalNode, last: number): void {
    if (last > lastNumberOf(tree)) tree.lastNumber = last;
}

function retireOldIds(tree: GoalNode): void {
    eachNode(tree, node => {
        const old = [node.shortId, node.localId].filter(id => typeof id === 'string').map(id => id!.toLowerCase());
        delete node.shortId;
        addFormerIds(node, old.filter(id => NUMBER_ID.test(id)));
        delete node.localId;
        delete node.number;
    });
}

// Gives a copy of a goal (an earlier version, a merge, a stale save) the IDs that `current` has.
// A task that `current` does not have keeps its number if no other task took it.
export function adoptIds(tree: GoalNode, current: GoalNode): void {
    if (!isCode(current.code)) return;
    const known = new Map<string, GoalNode>();
    const used = new Set<number>();
    eachNode(current, node => { known.set(node.id, node); if (isTaskNumber(node.number)) used.add(node.number); });
    const old = !isCode(tree.code);
    tree.code = current.code;
    keepLastNumber(tree, lastNumberOf(current));
    eachNode(tree, node => {
        const same = known.get(node.id);
        const shown = node.shortId;
        // Worked out again by assignShortIds().
        if (old) delete node.shortId;
        if (same && isTaskNumber(same.number)) node.number = same.number;
        else if (old || (isTaskNumber(node.number) && used.has(node.number))) delete node.number;
        if (same) addFormerIds(node, formerIdsOf(same));
        else if (old && shown && NUMBER_ID.test(shown)) addFormerIds(node, [shown]);
    });
}

// After a merge changed a goal's IDs, remembers those each task had here.
export function rememberIds(tree: GoalNode, before: GoalNode): void {
    const old = new Map<string, GoalNode>();
    eachNode(before, node => old.set(node.id, node));
    eachNode(tree, node => {
        const was = old.get(node.id);
        if (was) addFormerIds(node, [...formerIdsOf(was), was.shortId]);
    });
}

// After the app merged its unsaved changes into the saved goals: the numbers that are saved stay,
// because an agent may have been told them. A task added here with one of them gets another.
export function settleSavedIds(merged: Workspace, saved: Workspace, local: Workspace): void {
    for (const { id, tree } of merged.tabs) {
        const agreed = saved.tabs.find(tab => tab.id === id)?.tree;
        // New letters that were just chosen here are not undone.
        if (agreed?.code) adoptIds(tree, { ...agreed, code: isCode(tree.code) ? tree.code : agreed.code });
    }
    assignShortIds(merged);
    for (const { id, tree } of merged.tabs) {
        const before = local.tabs.find(tab => tab.id === id)?.tree;
        if (before) rememberIds(tree, before);
    }
}

// The IDs of a shared goal as others get them, or as they arrive. id_12 meant something on one
// computer only, so it stays there; anything that is not an ID is dropped.
export function cleanWireIds<T extends GoalNode>(tree: T): T {
    if (!isCode(tree.code)) delete tree.code;
    eachNode(tree, node => {
        if (node !== tree || !tree.code || !lastNumberOf(tree)) delete node.lastNumber;
        if (node === tree || !tree.code || !isTaskNumber(node.number)) delete node.number;
        if (node !== tree) delete node.code;
        const former = formerIdsOf(node).filter(id => SHORT_ID.test(id)).slice(-MAX_FORMER_IDS);
        if (former.length) node.formerIds = former.map(id => ({ id }));
        else delete node.formerIds;
    });
    return tree;
}

// Two goals here with the same letters. `mine` is the one that can change: a goal that was never
// shared, because other members use the letters of a shared one.
export function findClash(workspace: Workspace): { mine: Tab; other: Tab } | null {
    for (const mine of [...workspace.tabs].reverse()) {
        if (mine.tree.sharedIds) continue;
        const other = workspace.tabs.find(tab => tab !== mine && tab.tree.code === mine.tree.code);
        if (other) return { mine, other };
    }
    return null;
}

// Gives a goal new letters. Its tasks keep their numbers and remember the IDs they had.
// Links in notes are changed by changeGoalCode() in task-links.ts, which calls this.
export function giveNewCode(workspace: Workspace, tree: GoalNode): void {
    tree.code = newCode(tree.id, takenCodes(workspace));
    eachNode(tree, node => {
        const old = node.shortId;
        node.shortId = `gl_${tree.code}${node === tree ? '' : node.number}`;
        addFormerIds(node, [old]);
    });
}

// The tasks a short ID names, now or before. `tabId` is the goal to look in first.
function named(workspace: Workspace, value: string, tabId?: unknown): { node: GoalNode; tab: Tab }[] {
    const wanted = value.trim().toLowerCase();
    const all: { node: GoalNode; tab: Tab }[] = [];
    for (const tab of workspace.tabs) eachNode(tab.tree, node => { if (shortIdMatch(node, wanted)) all.push({ node, tab }); });
    const inGoal = all.filter(item => item.tab.id === tabId);
    return inGoal.length ? inGoal : all;
}

function unclear(value: string, found: { node: GoalNode; tab: Tab }[], idOf: (item: { node: GoalNode; tab: Tab }) => string): Error {
    const wanted = value.trim();
    const list = found.map(item => {
        const now = item.node.shortId === wanted.toLowerCase() ? '' : `, which is now ${item.node.shortId}`;
        return `"${item.node.title}" in "${item.tab.tree.title}"${now} (${idOf(item)})`;
    }).join('; ');
    return new Error(`${wanted} fits more than one task: ${list}. Work out which one is meant, or ask, and use the ID in brackets.`);
}

// Turn a short ID (gl_kfm40) into the node's internal ID. Other values pass through unchanged.
export function resolveNodeId<T>(workspace: Workspace, value: T, tabId?: unknown): T | string {
    if (!isShortId(value)) return value;
    const found = named(workspace, value, tabId);
    if (!found.length) throw new Error(`Task not found: ${value}`);
    if (found.length > 1) throw unclear(value, found, item => item.node.id);
    return found[0].node.id;
}

// A goal can be named by its tab ID, or by the short ID of any task inside it.
export function resolveTabId<T>(workspace: Workspace, value: T): T | string {
    if (!isShortId(value)) return value;
    const found = named(workspace, value);
    if (!found.length) throw new Error(`Task not found: ${value}`);
    if (new Set(found.map(item => item.tab)).size > 1) throw unclear(value, found, item => item.tab.id);
    return found[0].tab.id;
}

// "id_772 is now gl_kfm." for each of these values that is an ID a task had before.
export function movedIdNotes(workspace: Workspace, values: unknown[]): string[] {
    return [...new Set(values.filter(isShortId))].flatMap(value => {
        const found = named(workspace, value);
        const now = found[0]?.node.shortId;
        return found.length === 1 && now !== value.trim().toLowerCase() ? [`${value.trim()} is now ${now}.`] : [];
    });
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
    if (resolved.nodeId) resolved.nodeId = resolveNodeId(workspace, resolved.nodeId, resolved.tabId);
    if (resolved.parentId) resolved.parentId = resolveNodeId(workspace, resolved.parentId, resolved.tabId);
    return resolved as T;
}
