// Links from one task to another, written in notes as a Markdown link to # and a task ID:
// [See design](#id_12). Shared by the web app's notes view, the share sync and the tests.
// Pure: it only reads the workspace it is given.
//
// The ID is usually a short ID (#id_12), looked up in the reader's own workspace. A long
// internal ID (#node_lx3k_ab12c) works too. Only Markdown links count: #id_12 in plain text
// stays text. Any other #anchor is a normal link.
// Links hold no titles: a title is found only in the reader's workspace when the link is shown,
// so a link to a task outside a shared goal tells other members nothing but an opaque ID.
//
// Internal IDs on the wire keep links compatible with older clients and private goals.
import { assignShortIds, isSafeId, isSharedId, isShortId, matchesShortId } from './short-ids.ts';
import type { GoalNode, Workspace } from './types.ts';

// The shape of a task ID: a short ID or an internal node ID.
const TASK_ID = /^(?:[iI][dD]_\d{1,15}|node_[A-Za-z0-9_-]+)$/;
// The target of a Markdown link in notes: "](#x)", "](#x "Title")" or "](<#x>)".
// Group 1 is everything before the "#", group 2 the ID.
const LINK_TARGET = /(\]\(\s*<?)#([A-Za-z0-9_-]{1,100})(?=>?(?:\s|\)))/g;

const isTaskId = (value: string): boolean => isSafeId(value) && (TASK_ID.test(value) || isSharedId(value));

// Where code sits in the notes, as [start, end) ranges: fenced blocks (``` or ~~~) and inline
// code spans (`...`). A link written inside code is shown as text, so it is not a task link.
// Indented code blocks are not detected; they are rare in notes.
function codeRanges(notes: string): [number, number][] {
    const ranges: [number, number][] = [];
    const fence = /^ {0,3}(`{3,}|~{3,})/;
    let fenceChar = '';
    let fenceLength = 0;
    let blockStart = 0;
    let textStart = 0;
    let offset = 0;
    const inline = (from: number, to: number): void => {
        const text = notes.slice(from, to);
        const ticks = /`+/g;
        let open: RegExpExecArray | null;
        while ((open = ticks.exec(text))) {
            const run = open[0];
            const close = new RegExp(`(?<!\`)${run}(?!\`)`, 'g');
            close.lastIndex = open.index + run.length;
            const end = close.exec(text);
            if (!end) continue;
            ranges.push([from + open.index, from + end.index + run.length]);
            ticks.lastIndex = end.index + run.length;
        }
    };
    for (const line of notes.split('\n')) {
        const start = offset;
        offset += line.length + 1;
        const match = fence.exec(line);
        if (!fenceChar) {
            if (!match || (match[1][0] === '`' && line.slice(match[0].length).includes('`'))) continue;
            inline(textStart, start);
            fenceChar = match[1][0];
            fenceLength = match[1].length;
            blockStart = start;
        } else if (match && match[1][0] === fenceChar && match[1].length >= fenceLength && !line.slice(match[0].length).trim()) {
            ranges.push([blockStart, Math.min(offset, notes.length)]);
            fenceChar = '';
            textStart = Math.min(offset, notes.length);
        }
    }
    if (fenceChar) ranges.push([blockStart, notes.length]);
    else inline(textStart, notes.length);
    return ranges;
}

// The task links in notes that are not inside code, with their place in the text.
function linkMatches(notes: string): RegExpMatchArray[] {
    const code = notes.includes('`') || notes.includes('~~~') ? codeRanges(notes) : [];
    return Array.from(notes.matchAll(LINK_TARGET))
        .filter(match => !code.some(([start, end]) => match.index! >= start && match.index! < end));
}

// The task a link's href names (an internal ID or a short ID), or null if it is not a task link.
export function taskLinkTarget(href: unknown): string | null {
    if (typeof href !== 'string' || !href.startsWith('#')) return null;
    const target = href.slice(1);
    return isTaskId(target) ? target : null;
}

// Every task a note links to, in order, without repeats.
export function parseTaskLinks(notes: unknown): string[] {
    if (typeof notes !== 'string' || !notes.includes('](')) return [];
    return [...new Set(linkMatches(notes).map(match => match[2]).filter(isTaskId))];
}

// Changes each task link's ID with `change`. An ID it returns null for is kept.
export function rewriteTaskLinks(notes: string, change: (target: string) => string | null): string {
    if (!notes.includes('](')) return notes;
    let result = '';
    let last = 0;
    for (const match of linkMatches(notes)) {
        const [whole, before, target] = match;
        const next = isTaskId(target) ? change(target) : null;
        if (!next || !isTaskId(next)) continue;
        result += notes.slice(last, match.index) + `${before}#${next}`;
        last = match.index! + whole.length;
    }
    return result + notes.slice(last);
}

export interface LinkedTask {
    tabId: string;
    // The goal's title.
    goal: string;
    nodeId: string;
    shortId?: string;
    title: string;
}

function eachTask(workspace: Workspace | null | undefined, visit: (node: GoalNode, tabId: string, goal: string) => boolean | void): void {
    for (const tab of workspace?.tabs || []) {
        const goal = String(tab.tree?.title ?? '');
        const walk = (node: GoalNode | undefined, depth: number): boolean => {
            if (!node || typeof node !== 'object' || depth > 200) return false;
            if (visit(node, tab.id, goal)) return true;
            return (node.children || []).some(child => walk(child, depth + 1));
        };
        if (walk(tab.tree, 0)) return;
    }
}

const describe = (node: GoalNode, tabId: string, goal: string): LinkedTask =>
    ({ tabId, goal, nodeId: node.id, shortId: node.shortId, title: String(node.title ?? '') });

// The task a link target names in this workspace, or null if there is none (deleted, or in a goal
// that was not shared with the reader).
function lookup(workspace: Workspace | null | undefined, target: string): { node: GoalNode; tabId: string; goal: string } | null {
    const byShortId = isShortId(target);
    const wanted = byShortId ? target.toLowerCase() : target;
    let found: { node: GoalNode; tabId: string; goal: string } | null = null;
    eachTask(workspace, (node, tabId, goal) => {
        if (byShortId ? !matchesShortId(node, wanted) : node.id !== wanted) return false;
        found = { node, tabId, goal };
        return true;
    });
    return found;
}

export function resolveTaskLink(workspace: Workspace | null | undefined, target: string): LinkedTask | null {
    const found = lookup(workspace, target);
    return found && describe(found.node, found.tabId, found.goal);
}

// The tasks whose notes link to this one by any of its IDs.
// The task itself is left out. Results are in goal and map order.
export function findBacklinks(workspace: Workspace | null | undefined, nodeId: string): LinkedTask[] {
    const target = lookup(workspace, nodeId)?.node;
    if (!target) return [];
    const names = new Set([target.id]);
    if (target.localId) names.add(target.localId);
    if (target.shortId) names.add(target.shortId.toLowerCase());
    const found: LinkedTask[] = [];
    eachTask(workspace, (node, tabId, goal) => {
        if (node.id === target.id) return;
        const links = parseTaskLinks(node.notes);
        if (links.some(link => names.has(isShortId(link) ? link.toLowerCase() : link))) found.push(describe(node, tabId, goal));
    });
    return found;
}

function eachNote(tree: GoalNode, change: (notes: string) => string): void {
    const walk = (node: GoalNode | undefined, depth: number): void => {
        if (!node || typeof node !== 'object' || depth > 200) return;
        if (typeof node.notes === 'string') {
            const notes = change(node.notes);
            if (notes !== node.notes) node.notes = notes;
        }
        for (const child of node.children || []) walk(child, depth + 1);
    };
    walk(tree, 0);
}

// For a shared goal: changes short-ID links in the tree's notes, in place, to the internal IDs
// they name in this workspace. Links to no task here are kept as they are.
export function linksToInternalIds<T extends GoalNode>(tree: T, workspace: Workspace | null | undefined): T {
    eachNote(tree, notes => rewriteTaskLinks(notes, target => (isShortId(target) ? resolveTaskLink(workspace, target)?.nodeId ?? null : null)));
    return tree;
}

// The other way: changes internal-ID links in the tree's notes, in place, to this workspace's
// short IDs. Links to tasks this workspace does not have keep the internal ID.
export function linksToShortIds<T extends GoalNode>(tree: T, workspace: Workspace | null | undefined): T {
    eachNote(tree, notes => rewriteTaskLinks(notes, target => (isShortId(target) ? null : resolveTaskLink(workspace, target)?.shortId ?? null)));
    return tree;
}

// Importing a copy gives it fresh IDs. Match the original and copied trees by
// position so links within the import follow the copy, even across goals.
export function relinkCopies(workspace: Workspace, originals: unknown[], copies: GoalNode[]): void {
    assignShortIds(workspace);
    const targets = new Map<string, string>();
    const key = (id: string) => isShortId(id) ? id.toLowerCase() : id;
    function pair(source: unknown, copy: GoalNode): void {
        if (!source || typeof source !== 'object') return;
        const original = source as Partial<GoalNode>;
        for (const id of [original.id, original.shortId, original.localId]) {
            if (isSafeId(id)) targets.set(key(id), copy.shortId!);
        }
        copy.children?.forEach((child, index) => pair(original.children?.[index], child));
    }
    copies.forEach((tree, index) => pair(originals[index], tree));
    for (const tree of copies) eachNote(tree, notes => rewriteTaskLinks(notes, id => targets.get(key(id)) ?? null));
}
