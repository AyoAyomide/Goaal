// Pure data helpers for the web app: types, ID generation, deadlines, progress, tree layout
// and card themes. Nothing here touches the DOM or app state; the store (store.ts), the agent
// API (agent.ts) and Vue components all build on these. Moved unchanged from the legacy
// src/main.ts, except that the layout no longer writes `_subtreeWidth` onto nodes (it keeps
// the widths in a local map so it can run inside a Vue `computed`).
import { personText } from './people-names.ts';
import { MAX_NOTES_LENGTH } from '../../../server/src/shared/task-notes.ts';
import type { NoteCheck } from '../../../server/src/shared/task-notes.ts';
import { keptWorkers, parsePerson, validPeople } from '../../../server/src/shared/task-people.ts';
import { attachedPlaybooks, isAttachedPlaybook, keptPlaybookMarks, playbookProgress, regularChildren, validPlaybook } from '../../../server/src/shared/playbooks.ts';
import { importedRules, ruleApplies, validRules } from '../../../server/src/shared/task-rules.ts';
import { STATE_LABELS, measure, settleMark, usesReview, validReview } from '../../../server/src/shared/task-state.ts';
import type { TaskState } from '../../../server/src/shared/task-state.ts';
import { cloneAttachments } from '../../../server/src/shared/attachments.ts';
import { isSafeId } from '../../../server/src/shared/short-ids.ts';
import { TEMPLATES } from '../../../server/src/shared/templates.ts';
import type { Attachment, GoalNode, Tab, Viewport, Workspace } from '../../../server/src/shared/types.ts';

export type { NoteCheck };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// The app keeps progress figures on each node (recomputed after every change).
export interface AppNode extends GoalNode {
    children?: AppNode[];
    _progress?: number;
    _state?: TaskState;
    _completedLeaves?: number;
    _totalLeaves?: number;
}

// Each tab's camera remembers whether it has been fitted to the tree yet.
export interface AppViewport extends Viewport {
    initialized?: boolean;
}

export interface AppTab extends Tab {
    tree: AppNode;
    viewport: AppViewport;
}

export interface AppWorkspace extends Workspace {
    tabs: AppTab[];
}

// A tree to copy with fresh IDs: a template, an imported goal, or an existing node.
export interface CloneSource {
    title: string;
    notes?: string;
    assignee?: string;
    rules?: unknown;
    workers?: GoalNode['workers'];
    attachments?: Attachment[];
    completed?: boolean;
    ownWorkDone?: boolean;
    review?: GoalNode['review'];
    reviewStep?: boolean;
    playbook?: boolean;
    playbookCopy?: GoalNode['playbookCopy'];
    playbookStep?: string;
    collapsed?: boolean;
    deadline?: string | null;
    children?: CloneSource[];
}

// A backup file or import_workspace payload: a whole workspace or a single goal tree.
export type ImportPayload = Partial<CloneSource> & { workspace?: AppWorkspace };

export interface FoundNode {
    node: AppNode;
    parent: AppNode | null;
}

export interface ProgressStats {
    progress: number;
    completedLeaves: number;
    totalLeaves: number;
}

export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_TREES: Record<string, CloneSource> = TEMPLATES;
// The templates offered in the "New goal" dialog, in this order.
export const TEMPLATE_KEYS: TemplateKey[] = ['blank', 'webapp', 'skill', 'fitness', 'school', 'family', 'agents', 'sprint'];

export function isGoalTree(value: ImportPayload): value is ImportPayload & CloneSource {
    return Boolean(value.title);
}

// ---------------------------------------------------------------------------
// Layout constants (logical pixels) — identical to the legacy app.
// ---------------------------------------------------------------------------
export const NODE_WIDTH = 240;
export const NODE_HEIGHT = 184;
export const SIBLING_GAP = 36;
export const LEVEL_GAP = 84;
export const TOP_OFFSET = 144; // Accounts for floating header + multi-goal tab bar
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 2.2;
export const ZOOM_STEP = 0.15;

// ---------------------------------------------------------------------------
// IDs and cloning
// ---------------------------------------------------------------------------

export function generateId(): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') return 'node_' + crypto.randomUUID();
    return 'node_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
}

export function cloneWithFreshIds(node: CloneSource): AppNode {
    return {
        id: generateId(),
        title: node.title,
        ...(node.notes ? { notes: String(node.notes).slice(0, MAX_NOTES_LENGTH) } : {}),
        ...(node.attachments !== undefined ? { attachments: cloneAttachments(node.attachments) } : {}),
        ...(parsePerson(node.assignee) ? { assignee: node.assignee } : {}),
        ...keptWorkers(node.workers),
        ...importedRules(node.rules),
        ...keptPlaybookMarks(node),
        completed: Boolean(node.completed),
        ...(typeof node.ownWorkDone === 'boolean' ? { ownWorkDone: node.ownWorkDone } : {}),
        // An imported goal keeps its review step, so nothing waiting for approval is lost.
        ...(node.review && validReview(node) ? { review: node.review } : {}),
        ...(node.reviewStep === true ? { reviewStep: true } : {}),
        collapsed: Boolean(node.collapsed),
        deadline: node.deadline || null,
        children: (node.children || []).map(cloneWithFreshIds)
    };
}

export function createTabObject(tree: AppNode, setInitialized = false): AppTab {
    return {
        id: 'tab_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        tree,
        viewport: {
            x: 0,
            y: 0,
            scale: 1,
            initialized: setInitialized
        }
    };
}

// Imported backups come from outside the app: refuse IDs that are not plain tokens.
export function validateTreeIds(tab: AppTab): void {
    const walk = (node: AppNode, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 100 || !isSafeId(node.id)) throw new Error('Backup contains an invalid task ID.');
        if (!validPeople(node)) throw new Error('Backup contains an invalid person on a task.');
        if (!validRules(node)) throw new Error('Backup contains an invalid rule on a task.');
        if (!validReview(node)) throw new Error('Backup contains an invalid review state.');
        if (!validPlaybook(node)) throw new Error('Backup contains an invalid playbook.');
        (Array.isArray(node.children) ? node.children : []).forEach(child => walk(child, depth + 1));
    };
    if (!tab || !isSafeId(tab.id)) throw new Error('Backup contains an invalid goal ID.');
    walk(tab.tree, 0);
}

// The server saves nothing while one title is not text or is too long.
export function validateTreeTitles(tree: unknown): void {
    const { title, children } = tree as { title?: unknown; children?: unknown[] };
    if (typeof title !== 'string' || title.length > 10000) throw new Error('This file has a goal or task without a title, or with one that is too long.');
    children?.forEach(validateTreeTitles);
}

// A file can come from anyone, so the user must agree to its rules first, as cloneWithFreshIds does for one goal.
export function markImportedRules(node: AppNode): void {
    const { rules } = importedRules(node.rules);
    if (rules) node.rules = rules;
    else delete node.rules;
    node.children?.forEach(markImportedRules);
}

// ---------------------------------------------------------------------------
// Deadlines
// ---------------------------------------------------------------------------

export function normalizeDeadline(value: string | null | undefined): string | null {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString();
}

export interface Countdown {
    iso: string;
    isOverdue: boolean;
    diffMs: number;
    // "3d 4h 5m left" / "Overdue by 2h 3m 4s"
    label: string;
    // "3d 4h" / "-2h"
    compactLabel: string;
    // Tailwind classes for the countdown badge (emerald, amber within 24h, rose when overdue).
    badgeClass: string;
}

export function formatCountdown(deadlineIso: string | null | undefined, nowMs = Date.now()): Countdown | null {
    const iso = normalizeDeadline(deadlineIso);
    if (!iso) return null;
    const targetMs = new Date(iso).getTime();
    const diffMs = targetMs - nowMs;
    const isOverdue = diffMs < 0;
    const absMs = Math.abs(diffMs);

    const totalSeconds = Math.floor(absMs / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    let summary = '';
    if (days > 0) {
        summary = `${days}d ${hours}h ${minutes}m`;
    } else if (hours > 0) {
        summary = `${hours}h ${minutes}m ${seconds}s`;
    } else {
        summary = `${minutes}m ${seconds}s`;
    }

    let badgeClass = 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/40';
    if (isOverdue) {
        badgeClass = 'bg-rose-50 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
    } else if (diffMs <= 86400000) {
        badgeClass = 'bg-amber-50 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800';
    }

    return {
        iso,
        isOverdue,
        diffMs,
        label: isOverdue ? `Overdue by ${summary}` : `${summary} left`,
        compactLabel: isOverdue ? `-${days > 0 ? days + 'd' : hours + 'h'}` : `${days > 0 ? days + 'd ' + hours + 'h' : hours + 'h ' + minutes + 'm'}`,
        badgeClass
    };
}

// Value for an <input type="datetime-local"> showing the deadline in local time ('' if none).
export function toDatetimeLocalValue(isoString: string | null | undefined): string {
    const iso = normalizeDeadline(isoString);
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The live preview line of the deadline dialog, for the value typed into its input.
export function deadlinePreview(value: string | null | undefined, nowMs = Date.now()): { text: string; className: string } {
    const cd = formatCountdown(value, nowMs);
    if (!cd) {
        return {
            text: 'No deadline set',
            className: 'text-[11px] font-mono bg-subtle border border-line rounded-xl px-3 py-2 text-muted',
        };
    }
    return {
        text: `${cd.label} • ${new Date(cd.iso).toLocaleString()}`,
        className: `text-[11px] font-mono font-semibold rounded-xl px-3 py-2 border ${cd.badgeClass}`,
    };
}

// ---------------------------------------------------------------------------
// Tree queries and progress
// ---------------------------------------------------------------------------

// Fills in _progress, _state, _completedLeaves and _totalLeaves on every node, and sets `completed`
// to match its state. Takes the root of a goal, which says whether the goal uses Review.
export function computeProgress(root: AppNode): ProgressStats {
    return measure(root, usesReview(root), (item, { state, progress, completedLeaves, totalLeaves }, finished) => {
        const node = item as AppNode;
        settleMark(node, state, finished);
        // Only real changes are written, so Vue does not redraw every card.
        if (node._progress !== progress) node._progress = progress;
        if (node._state !== state) node._state = state;
        if (Boolean(node.completed) !== (state === 'complete')) node.completed = state === 'complete';
        if (node._completedLeaves !== completedLeaves) node._completedLeaves = completedLeaves;
        if (node._totalLeaves !== totalLeaves) node._totalLeaves = totalLeaves;
    });
}

export function findNodeAndParent(root: AppNode | null | undefined, targetId: string | null | undefined, parent: AppNode | null = null): FoundNode | null {
    if (!root) return null;
    if (root.id === targetId) {
        return { node: root, parent };
    }
    for (const child of root.children || []) {
        const res = findNodeAndParent(child, targetId, root);
        if (res) return res;
    }
    return null;
}

export function countDescendants(node: AppNode): number {
    let count = 0;
    for (const child of regularChildren(node)) {
        count += 1 + countDescendants(child);
    }
    return count;
}

// The text copied by a task editor's "Copy" button.
export function describeNode(tab: AppTab, nodeId: string): string {
    const found = findNodeAndParent(tab.tree, nodeId);
    if (!found) return '';
    const { node, parent } = found;
    const pct = node._progress ?? 0;
    const children = regularChildren(node);
    const playbooks = attachedPlaybooks(node);
    const lines = [
        `Task: ${node.title}`,
        `ID: ${node.shortId}`,
        `Status: ${STATE_LABELS[node._state ?? 'open']} (${pct}%)`,
        `Goal: ${tab.tree.title} (${tab.tree.shortId})`,
    ];
    if (parent) lines.push(`Parent: ${parent.title} (${parent.shortId})`);
    if (node.assignee) lines.push(`Assigned to: ${personText(node.assignee)}`);
    if (node.workers?.length) lines.push(`Worked on by: ${node.workers.map(worker => personText(worker.id)).join(', ')}`);
    if (node.rules?.length) lines.push('Rules:', ...node.rules.map(rule => `  - ${rule.text}${ruleApplies(rule) ? '' : ' (not agreed yet)'}`));
    if (node.notes) {
        lines.push('Notes:');
        for (const line of node.notes.trimEnd().split('\n')) lines.push(line.trim() ? `  ${line}` : '');
    }
    if (playbooks.length) {
        lines.push(`Playbooks (${playbooks.length}):`);
        for (const pb of playbooks) {
            const { done, total } = playbookProgress(pb);
            lines.push(`  - ${pb.title} (${done}/${total})`);
        }
    }
    if (children.length) {
        lines.push(`Sub-tasks (${children.length}):`);
        for (const child of children) {
            lines.push(`  - [${child._state === 'complete' ? 'x' : child._state === 'review' ? 'r' : ' '}] ${child.title} (${child.shortId})`);
        }
    }
    return lines.join('\n');
}

// A goal with all its tasks and notes, as text to paste somewhere.
export function describeGoal({ tree }: { tree: GoalNode }): string {
    const lines: string[] = [];
    const walk = (node: GoalNode, depth: number): void => {
        const indent = '  '.repeat(depth);
        lines.push(`${indent}- [${node.completed ? 'x' : ' '}] ${node.title}`);
        for (const line of node.notes?.trimEnd().split('\n') ?? []) lines.push(line.trim() ? `${indent}  ${line}` : '');
        node.children?.forEach(child => walk(child, depth + 1));
    };
    walk(tree, 0);
    return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Layout engine: recursive subtree widths for an overlap-free top-down tree.
// ---------------------------------------------------------------------------

export interface PositionedNode {
    node: AppNode;
    x: number;
    y: number;
    depth: number;
}

export interface Connector {
    // Stable key for v-for: "<parentId>-><childId>".
    key: string;
    childId: string;
    // SVG path data: a cubic bezier from the bottom centre of the parent to the top centre of the child.
    d: string;
    // True when the child is 100% done; draw it with stroke 'var(--state-done, #10B981)', else 'var(--connector-color)'.
    done: boolean;
    stroke: string;
}

export interface TreeLayout {
    nodes: PositionedNode[];
    connectors: Connector[];
    // Size for the connectors <svg> (legacy: max extent + 80).
    width: number;
    height: number;
    // Bounding box of all cards, in world coordinates.
    bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

function childrenShown(node: AppNode): AppNode[] {
    return (!node.collapsed && Array.isArray(node.children)) ? node.children.filter(child => !isAttachedPlaybook(child)) : [];
}

function measureSubtree(node: AppNode, widths: Map<AppNode, number>): number {
    const children = childrenShown(node);
    if (children.length === 0) {
        widths.set(node, NODE_WIDTH);
        return NODE_WIDTH;
    }
    let total = 0;
    children.forEach((child, idx) => {
        total += measureSubtree(child, widths);
        if (idx > 0) total += SIBLING_GAP;
    });
    const width = Math.max(NODE_WIDTH, total);
    widths.set(node, width);
    return width;
}

function layoutSubtree(node: AppNode, leftX: number, topY: number, depth: number, positioned: PositionedNode[], widths: Map<AppNode, number>): PositionedNode[] {
    measureSubtree(node, widths);
    const x = leftX + (widths.get(node)! - NODE_WIDTH) / 2;
    const y = topY;
    positioned.push({ node, x, y, depth });

    const children = childrenShown(node);
    if (children.length > 0) {
        let childrenSpan = 0;
        children.forEach((child, idx) => {
            childrenSpan += widths.get(child) || NODE_WIDTH;
            if (idx > 0) childrenSpan += SIBLING_GAP;
        });

        let cursorX = (x + NODE_WIDTH / 2) - (childrenSpan / 2);
        const childTopY = y + NODE_HEIGHT + LEVEL_GAP;

        for (const child of children) {
            const cw = widths.get(child) || NODE_WIDTH;
            layoutSubtree(child, cursorX, childTopY, depth + 1, positioned, widths);
            cursorX += cw + SIBLING_GAP;
        }
    }

    return positioned;
}

// A line from the bottom centre of a card to the top centre of one below it.
export function wirePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
    const midY = (from.y + to.y) / 2;
    return `M ${from.x} ${from.y} C ${from.x} ${midY}, ${to.x} ${midY}, ${to.x} ${to.y}`;
}

// Positions every visible card (collapsed branches hide their children) and the connectors
// between them. Pure: safe to call from a Vue computed.
export function layoutTree(root: AppNode): TreeLayout {
    const positioned = layoutSubtree(root, 0, 0, 0, [], new Map());
    const posMap = new Map<string, PositionedNode>();
    let maxX = NODE_WIDTH;
    let maxY = NODE_HEIGHT;
    let minX = Infinity, bMaxX = -Infinity, minY = Infinity, bMaxY = -Infinity;
    for (const item of positioned) {
        posMap.set(item.node.id, item);
        maxX = Math.max(maxX, item.x + NODE_WIDTH);
        maxY = Math.max(maxY, item.y + NODE_HEIGHT);
        minX = Math.min(minX, item.x);
        bMaxX = Math.max(bMaxX, item.x + NODE_WIDTH);
        minY = Math.min(minY, item.y);
        bMaxY = Math.max(bMaxY, item.y + NODE_HEIGHT);
    }
    if (!Number.isFinite(minX)) {
        minX = 0; bMaxX = NODE_WIDTH; minY = 0; bMaxY = NODE_HEIGHT;
    }

    const connectors: Connector[] = [];
    for (const item of positioned) {
        if (item.node.collapsed) continue;
        const startX = item.x + NODE_WIDTH / 2;
        const startY = item.y + NODE_HEIGHT;
        for (const child of item.node.children || []) {
            const childPos = posMap.get(child.id);
            if (!childPos) continue;
            const endX = childPos.x + NODE_WIDTH / 2;
            const endY = childPos.y;
            const done = child._progress === 100;
            connectors.push({
                key: `${item.node.id}->${child.id}`,
                childId: child.id,
                d: wirePath({ x: startX, y: startY }, { x: endX, y: endY }),
                done,
                stroke: done ? 'var(--state-done, #10B981)' : 'var(--connector-color)',
            });
        }
    }

    return {
        nodes: positioned,
        connectors,
        width: maxX + 80,
        height: maxY + 80,
        bounds: { minX, minY, maxX: bMaxX, maxY: bMaxY },
    };
}

// ---------------------------------------------------------------------------
// Card theme by depth
// ---------------------------------------------------------------------------

export interface DepthTheme {
    // Classes for the small label badge at the top of the card.
    badge: string;
    label: 'MAIN GOAL' | 'MILESTONE' | 'TASK';
    // Classes for the card border.
    border: string;
    // Class for the progress bar fill.
    bar: string;
}

export function getDepthTheme(depth: number): DepthTheme {
    if (depth === 0) {
        return {
            badge: 'bg-emerald-600 text-white',
            label: 'MAIN GOAL',
            border: 'border-emerald-300 dark:border-emerald-500 ring-2 ring-emerald-500/15',
            bar: 'bg-emerald-600'
        };
    }
    if (depth === 1) {
        return {
            badge: 'bg-subtle text-muted',
            label: 'MILESTONE',
            border: 'border-line',
            bar: 'bg-slate-400'
        };
    }
    return {
        badge: 'bg-subtle text-muted',
        label: 'TASK',
        border: 'border-line',
        bar: 'bg-slate-400'
    };
}

// Collapses line breaks in a single-line editor field (task title, note item), as the legacy
// editor did on every keystroke.
export function singleLine(value: string): string {
    return value.replace(/\s*\r?\n\s*/g, ' ');
}
