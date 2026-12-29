// Undo and redo. Each change is kept as the goals before and after it. Undoing merges the
// difference into the current goals, so changes made meanwhile by an AI assistant or another
// device stay. The store (store.ts) owns the workspace and applies what this module returns.
import { mergeWorkspace } from '../../../server/src/shared/merge.ts';
import type { Tab, Workspace } from '../../../server/src/shared/types.ts';

const MAX_STEPS = 100;
// Typing in one field without a pause this long is a single step.
const TYPING_PAUSE_MS = 1000;

type SavedTab = Pick<Tab, 'id' | 'tree'>;

interface Step {
    before: SavedTab[];
    after: SavedTab[];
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

export function createHistory(tabs: readonly SavedTab[]) {
    const snapshot = (from: readonly SavedTab[]): SavedTab[] => from.map(({ id, tree }) => copy({ id, tree }));
    let current = snapshot(tabs);
    let undoSteps: Step[] = [];
    let redoSteps: Step[] = [];

    function step(from: Step[], to: Step[], undoing: boolean): { workspace: Workspace; changedTabIds: string[] } | null {
        for (let entry = from.pop(); entry; entry = from.pop()) {
            const [base, target] = undoing ? [entry.after, entry.before] : [entry.before, entry.after];
            const merged = mergeWorkspace<Workspace>({ tabs: base }, { tabs: current }, { tabs: target });
            const result = snapshot(merged.tabs);
            // Skip a step with nothing left to change, or that would leave no goal at all.
            if (!result.length || same(result, current)) continue;
            to.push(undoing ? { before: result, after: current, at: 0 } : { before: current, after: result, at: 0 });
            const old = new Map(current.map(tab => [tab.id, tab]));
            const changedTabIds = result.filter(tab => !same(tab, old.get(tab.id))).map(tab => tab.id);
            current = result;
            return { workspace: { tabs: copy(result) }, changedTabIds };
        }
        return null;
    }

    return {
        // After a change made here. `field` names the field being typed in, if any.
        record(next: readonly SavedTab[], field?: string): void {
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
        follow(next: readonly SavedTab[]): void {
            current = snapshot(next);
            const last = undoSteps.at(-1);
            if (last) last.field = undefined;
        },
        undo: () => step(undoSteps, redoSteps, true),
        redo: () => step(redoSteps, undoSteps, false),
        canUndo: () => undoSteps.length > 0,
        canRedo: () => redoSteps.length > 0,
    };
}
