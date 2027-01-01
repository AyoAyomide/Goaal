// Undo and redo. Each change is kept as the goals before and after it. Undoing merges the
// difference into the current goals, so changes made meanwhile by an AI assistant or another
// device stay. The store (store.ts) owns the workspace and applies what this module returns.
import { mergeWorkspace } from '../../../server/src/shared/merge.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';

const MAX_STEPS = 100;
// Typing in one field without a pause this long is a single step.
const TYPING_PAUSE_MS = 1000;

type SavedGoals = Pick<Workspace, 'tabs' | 'folders'>;

interface Step {
    before: SavedGoals;
    after: SavedGoals;
    // The field being typed in, while more typing can still join this step.
    field?: string;
    at: number;
}

// A copy without camera positions and computed figures (_progress …). Strings are shared, so
// attached files are not duplicated in memory for every step.
function copy<T>(value: T): T {
    if (Array.isArray(value)) return value.map(copy) as T;
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
        .filter(([key, item]) => item !== undefined && !key.startsWith('_'))
        .map(([key, item]) => [key, copy(item)])) as T;
}

export function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

export function createHistory(goals: SavedGoals) {
    const snapshot = ({ tabs, folders }: SavedGoals): SavedGoals => copy({ tabs: tabs.map(({ id, tree, folderId }) => ({ id, tree, folderId })), folders });
    let current = snapshot(goals);
    let undoSteps: Step[] = [];
    let redoSteps: Step[] = [];

    // Whether every goal and folder of `before` is still in `after`.
    const keepsAll = (before: SavedGoals, after: SavedGoals): boolean => ([[before.tabs, after.tabs], [before.folders ?? [], after.folders ?? []]] as const)
        .every(([had, has]) => { const ids = new Set(has.map(({ id }) => id)); return had.every(({ id }) => ids.has(id)); });

    // `mayDelete`: only the owner of a workspace can delete goals and folders. For others, a step that would do so stays
    // where it is ('owner-only'). Going on to the step before it would undo something else than they asked for.
    function step(from: Step[], to: Step[], undoing: boolean, mayDelete: boolean): { workspace: Workspace; changedTabIds: string[] } | 'owner-only' | null {
        for (let entry = from.pop(); entry; entry = from.pop()) {
            const [base, target] = undoing ? [entry.after, entry.before] : [entry.before, entry.after];
            const merged = mergeWorkspace<SavedGoals>(base, current, target);
            const result = snapshot(merged);
            // Skip a step with nothing left to change.
            if (same(result, current)) continue;
            if (!mayDelete && !keepsAll(current, result)) { from.push(entry); return 'owner-only'; }
            to.push(undoing ? { before: result, after: current, at: 0 } : { before: current, after: result, at: 0 });
            const old = new Map(current.tabs.map(tab => [tab.id, tab]));
            const changedTabIds = result.tabs.filter(tab => !same(tab, old.get(tab.id))).map(tab => tab.id);
            current = result;
            return { workspace: copy(result), changedTabIds };
        }
        return null;
    }

    return {
        // After a change made here. `field` names the field being typed in, if any.
        record(next: SavedGoals, field?: string): void {
            const after = snapshot(next);
            if (same(after, current)) return;
            const last = undoSteps.at(-1);
            const at = Date.now();
            if (field && last?.field === field && at - last.at < TYPING_PAUSE_MS) {
                last.after = after;
                last.at = at;
            } else {
                undoSteps = [...undoSteps, { before: current, after, field, at }].slice(-MAX_STEPS);
            }
            redoSteps = [];
            current = after;
        },
        // After a change that arrived from elsewhere: it is not undone from here.
        follow(next: SavedGoals): void {
            current = snapshot(next);
            const last = undoSteps.at(-1);
            if (last) last.field = undefined;
        },
        // The goals as they were saved last, when `next` is different. For a change that is not allowed.
        before(next: SavedGoals): Workspace | null {
            return same(snapshot(next), current) ? null : copy(current);
        },
        // After the access changed: these steps are about goals that this person may not see or change now.
        clear(): void {
            undoSteps = [];
            redoSteps = [];
        },
        undo: (mayDelete = true) => step(undoSteps, redoSteps, true, mayDelete),
        redo: (mayDelete = true) => step(redoSteps, undoSteps, false, mayDelete),
        canUndo: () => undoSteps.length > 0,
        canRedo: () => redoSteps.length > 0,
    };
}
