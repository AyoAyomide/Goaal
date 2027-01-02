// Links from one task to another, written in notes as a Markdown link to # and a task ID:
// [See design](#gl_kfm12). Shared by the web app's notes view, the share sync and the tests.
// Pure: it only reads the workspace it is given.
//
// The ID is usually a short ID (#gl_kfm12), looked up in the reader's own workspace. A long
// internal ID (#node_lx3k_ab12c) works too. A short ID means the task in the note's own goal first,
// then one in a private goal. Only Markdown links count: #gl_kfm12 in plain text
// stays text. Any other #anchor is a normal link.
// Links hold no titles: a title is found only in the reader's workspace when the link is shown,
// so a link to a task outside a shared goal tells other members nothing but an opaque ID.
//
// Internal IDs on the wire keep links compatible with older clients and private goals.
import { assignShortIds, formerIdsOf, giveNewCode, hashPart, isHashId, isSafeId, isShortId, shortIdMatch } from './short-ids.ts';
import type { GoalNode, Workspace } from './types.ts';

// The shape of an internal node ID.
const NODE_ID = /^node_[A-Za-z0-9_-]+$/;
// The target of a Markdown link in notes: "](#x)", "](#x "Title")" or "](<#x>)".
// Group 1 is everything before the "#", group 2 the ID.
const LINK_TARGET = /(\]\(\s*<?)#([A-Za-z0-9_-]{1,100})(?=>?(?:\s|\)))/g;

const isTaskId = (value: string): boolean => isSafeId(value) && (NODE_ID.test(value) || isShortId(value));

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

function eachTask(workspace: Workspace | null | undefined, visit: (node: GoalNode, tabId: string, goal: string, root: GoalNode) => boolean | void): void {
    for (const tab of workspace?.tabs || []) {
        const goal = String(tab.tree?.title ?? '');
        const walk = (node: GoalNode | undefined, depth: number): boolean => {
            if (!node || typeof node !== 'object' || depth > 200) return false;
            if (visit(node, tab.id, goal, tab.tree)) return true;
            return (node.children || []).some(child => walk(child, depth + 1));
        };
        if (walk(tab.tree, 0)) return;
    }
}

const describe = (node: GoalNode, tabId: string, goal: string): LinkedTask =>
    ({ tabId, goal, nodeId: node.id, shortId: node.shortId, title: String(node.title ?? '') });

// The task a link target names in this workspace, or null if there is none (deleted, or in a goal
// that was not shared with the reader). `from` is the ID of the root of the goal the link is in.
function lookup(workspace: Workspace | null | undefined, target: string, from?: string): { node: GoalNode; tabId: string; goal: string } | null {
    const byShortId = isShortId(target);
    const wanted = byShortId ? target.toLowerCase() : target;
    let found: { node: GoalNode; tabId: string; goal: string } | null = null;
    let best = Infinity;
    eachTask(workspace, (node, tabId, goal, root) => {
        const match = byShortId ? shortIdMatch(node, wanted) : node.id === wanted ? 'now' : null;
        if (!match) return false;
        // An ID a task has now goes before one that another had earlier.
        const rank = !byShortId ? 0 : root.id === from ? (match === 'now' ? 0 : 1) : match === 'before' ? 4 : root.sharedIds ? 3 : 2;
        if (rank < best) { found = { node, tabId, goal }; best = rank; }
        return best === 0;
    });
    return found;
}

export function resolveTaskLink(workspace: Workspace | null | undefined, target: string, from?: string): LinkedTask | null {
    const found = lookup(workspace, target, from);
    return found && describe(found.node, found.tabId, found.goal);
}

// The tasks whose notes link to this one by any of its IDs.
// The task itself is left out. Results are in goal and map order.
export function findBacklinks(workspace: Workspace | null | undefined, nodeId: string): LinkedTask[] {
    const target = lookup(workspace, nodeId)?.node;
    if (!target) return [];
    const found: LinkedTask[] = [];
    eachTask(workspace, (node, tabId, goal, root) => {
        if (node.id === target.id) return;
        const links = parseTaskLinks(node.notes);
        if (links.some(link => link === target.id || (isShortId(link) && shortIdMatch(target, link.toLowerCase()) && lookup(workspace, link, root.id)?.node === target))) found.push(describe(node, tabId, goal));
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
    eachNote(tree, notes => rewriteTaskLinks(notes, target => (isShortId(target) ? resolveTaskLink(workspace, target, tree.id)?.nodeId ?? null : null)));
    return tree;
}

// The other way: changes internal-ID links in the tree's notes, in place, to this workspace's
// short IDs. Links to tasks this workspace does not have keep the internal ID, and so do links
// whose short ID would name another task from here.
export function linksToShortIds<T extends GoalNode>(tree: T, workspace: Workspace | null | undefined): T {
    eachNote(tree, notes => rewriteTaskLinks(notes, target => {
        const shortId = isShortId(target) ? undefined : resolveTaskLink(workspace, target)?.shortId;
        return shortId && resolveTaskLink(workspace, shortId, tree.id)?.nodeId === target ? shortId : null;
    }));
    return tree;
}

function relinkPlaybooks(workspace: Workspace, originals: unknown[], copies: GoalNode[], originalTabs: unknown[]): void {
    const tabIds = new Map(workspace.tabs.map(tab => [tab.tree.id, tab.id]));
    const playbooks = new Map<unknown, { tabId: string; steps: Map<unknown, string> }>();
    copies.forEach((tree, index) => {
        const sourceId = (originalTabs[index] as { id?: unknown } | null | undefined)?.id;
        const tabId = tabIds.get(tree.id);
        if (!tree.playbook || !tabId || !isSafeId(sourceId)) return;
        const steps = new Map<unknown, string>();
        const pair = (source: Partial<GoalNode> | null | undefined, copy: GoalNode): void => {
            steps.set(source?.id, copy.id);
            copy.children?.forEach((child, at) => pair(source?.children?.[at], child));
        };
        pair(originals[index] as GoalNode, tree);
        playbooks.set(sourceId, { tabId, steps });
    });
    if (!playbooks.size) return;
    const walk = (node: GoalNode, steps?: Map<unknown, string>): void => {
        const source = node.playbookCopy && playbooks.get(node.playbookCopy.sourceId);
        if (source) node.playbookCopy!.sourceId = source.tabId;
        const within = node.playbookCopy ? source?.steps : steps;
        const step = node.playbookStep === undefined ? undefined : within?.get(node.playbookStep);
        if (step) node.playbookStep = step;
        for (const child of node.children ?? []) walk(child, within);
    };
    for (const tree of copies) walk(tree);
}

// Importing a copy gives it fresh IDs. Match the original and copied trees by
// position so links within the import follow the copy, even across goals.
// `originalTabs`: the goals of a backup as they were, in the same order. An attached playbook follows its playbook if that is in the
// backup too. Else it keeps the playbook that is here.
export function relinkCopies(workspace: Workspace, originals: unknown[], copies: GoalNode[], originalTabs: unknown[] = []): void {
    assignShortIds(workspace);
    // Goals in one backup can share an ID, so each looks in itself first.
    const all = new Map<string, string>();
    const key = (id: string) => isHashId(id) ? id.slice(5).toLowerCase() : isShortId(id) ? id.toLowerCase() : id;
    const own = copies.map((tree, index) => {
        const targets = new Map<string, string>();
        const pair = (source: unknown, copy: GoalNode): void => {
            if (!source || typeof source !== 'object') return;
            const original = source as GoalNode;
            for (const id of [...formerIdsOf(original), original.localId, original.shortId, original.id]) if (isSafeId(id)) targets.set(key(id), copy.shortId!);
            if (isSafeId(original.id)) targets.set(hashPart(original.id), copy.shortId!);
            copy.children?.forEach((child, index) => pair(original.children?.[index], child));
        };
        pair(originals[index], tree);
        for (const [id, shortId] of targets) if (!all.has(id)) all.set(id, shortId);
        return targets;
    });
    relinkPlaybooks(workspace, originals, copies, originalTabs);
    copies.forEach((tree, index) => eachNote(tree, notes => rewriteTaskLinks(notes, id => own[index].get(key(id)) ?? all.get(key(id)) ?? null)));
}

// Gives a goal new letters, and changes the links to its tasks in all notes here.
export function changeGoalCode(workspace: Workspace, tabId: string): void {
    const tree = workspace.tabs.find(tab => tab.id === tabId)?.tree;
    if (!tree) return;
    // Find what each link means before the letters change.
    const links = new Map<string, Map<string, GoalNode>>();
    for (const tab of workspace.tabs) {
        const found = new Map<string, GoalNode>();
        eachNote(tab.tree, notes => {
            for (const link of parseTaskLinks(notes)) {
                const target = isShortId(link) && !found.has(link) ? lookup(workspace, link, tab.tree.id) : null;
                if (target?.tabId === tabId) found.set(link, target.node);
            }
            return notes;
        });
        links.set(tab.id, found);
    }
    giveNewCode(workspace, tree);
    for (const tab of workspace.tabs) eachNote(tab.tree, notes => rewriteTaskLinks(notes, link => links.get(tab.id)!.get(link)?.shortId ?? null));
}
