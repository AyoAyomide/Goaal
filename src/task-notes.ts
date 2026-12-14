// A task's notes: a list of bullet sentences and checkboxes, shared by the app, CLI, and MCP server.
// Stored as plain text in `node.notes`, one item per line:
//   - [ ] an open checkbox
//   - [x] a ticked checkbox
//   - a bullet sentence
// Every ticked checkbox counts toward the task's progress, alongside its sub-tasks.
import type { GoalNode } from './types.ts';

const CHECK_LINE = /^\s*(?:[-*•]\s*)?\[( |x|X)\]\s?(.*)$/;
const BULLET_LINE = /^\s*(?:[-*•]\s?)?(.*)$/;
export const MAX_NOTES_LENGTH = 20000;

export interface NoteItem {
    type: 'check' | 'bullet';
    done: boolean;
    text: string;
}

// Arguments of set_notes, add_note, and check_note, as received from a caller.
export interface NoteArgs {
    notes?: unknown;
    text?: unknown;
    checkbox?: unknown;
    done?: unknown;
    item?: unknown;
}

export function parseNotes(notes: unknown): NoteItem[] {
    if (typeof notes !== 'string' || !notes.trim()) return [];
    return notes.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
        const check = line.match(CHECK_LINE);
        if (check) return { type: 'check', done: check[1] !== ' ', text: check[2].trim() };
        // BULLET_LINE matches every line.
        return { type: 'bullet', done: false, text: line.match(BULLET_LINE)![1].trim() };
    });
}

export function formatNotes(items: readonly NoteItem[]): string {
    return items
        .map((item) => {
            const text = String(item.text ?? '').replace(/\s*\r?\n\s*/g, ' ');
            return item.type === 'check' ? `- [${item.done ? 'x' : ' '}] ${text}` : `- ${text}`;
        })
        .join('\n');
}

export function checklistStats(notes: unknown): { done: number; total: number } {
    const checks = parseNotes(notes).filter((item) => item.type === 'check');
    return { done: checks.filter((item) => item.done).length, total: checks.length };
}

// Tick or clear every checkbox, used when a whole task is marked complete or reopened.
export function setAllChecks(notes: string, done: boolean): string {
    const items = parseNotes(notes);
    if (!items.some((item) => item.type === 'check')) return notes;
    return formatNotes(items.map((item) => (item.type === 'check' ? { ...item, done } : item)));
}

// A task's progress is the average of its sub-tasks' progress and its checkboxes (each 0 or 100).
// A task with neither uses its own completed flag. Returns null in that case so callers keep the flag.
export function combinedProgress(node: Pick<GoalNode, 'notes'>, childProgresses: readonly number[]): number | null {
    const { done, total } = checklistStats(node.notes);
    const count = childProgresses.length + total;
    if (!count) return null;
    const sum = childProgresses.reduce((acc, value) => acc + value, 0) + done * 100;
    return Math.round(sum / count);
}

// Shared by the MCP server, CLI, and in-app console: set_notes, add_note, and check_note.
// Changes node.notes in place and returns the numbered items.
export function editNotes(node: GoalNode, name: string, args: NoteArgs): Array<NoteItem & { item: number }> {
    let items = parseNotes(node.notes);
    if (name === 'set_notes') {
        items = parseNotes(args.notes);
    } else if (name === 'add_note') {
        const text = String(args.text ?? '').trim();
        if (!text) throw new Error('Item text is required.');
        items.push({ type: args.checkbox ? 'check' : 'bullet', done: Boolean(args.checkbox && args.done), text });
    } else if (name === 'check_note') {
        const item = items[Number(args.item) - 1];
        if (!item) throw new Error(`Item ${args.item} not found. This task has ${items.length} item(s).`);
        if (item.type !== 'check') throw new Error(`Item ${args.item} is a bullet, not a checkbox.`);
        item.done = typeof args.done === 'boolean' ? args.done : !item.done;
    } else {
        throw new Error(`Unknown notes action: ${name}`);
    }
    const notes = formatNotes(items);
    if (notes.length > MAX_NOTES_LENGTH) throw new Error(`Notes are limited to ${MAX_NOTES_LENGTH} characters.`);
    if (notes) node.notes = notes;
    else delete node.notes;
    return items.map((item, index) => ({ item: index + 1, ...item }));
}
