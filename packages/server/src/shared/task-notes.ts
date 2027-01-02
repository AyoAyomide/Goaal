// A task's notes: plain text or Markdown, shared by the app, CLI, and MCP server. `node.notes`
// holds exactly what was written; the app shows it rendered (src/app/rich-text.ts).
// Checkboxes ("- [ ] step" and "- [x] step") are the only part Goaal reads: every ticked one
// counts toward the task's progress, alongside its sub-tasks.
import type { GoalNode } from './types.ts';

// An optional quote and list marker, then the box.
const CHECK_LINE = /^(\s*(?:>\s*)*(?:(?:[-*+•]|\d{1,9}[.)])\s+)?)\[( |x|X)\](?=\s|$)(.*)$/;
const LIST_LINE = /^\s*(?:>\s*)*(?:[-*+•]|\d{1,9}[.)])\s/;
const FENCE_LINE = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/;
export const MAX_NOTES_LENGTH = 20000;
// How AI assistants are asked to write tasks, unless the user wants something else.
export const TITLE_FORMAT = 'Start with a verb and say what gets done, in about 4-8 words ("Fix the login redirect", not "Work on auth").';
export const NOTES_FORMAT = `Plain text or Markdown, shown to the user rendered like a README. Keep it short enough to take in at a glance. Unless the user asks for another format, pick from this template only the lines the task needs; a task whose title says it all needs no notes:
- Goal: <why it matters, one short sentence>
- Scope: <file, area or limit>
- Done when: <a result someone can check>
- [ ] <one small step>
"- [ ]" and "- [x]" lines are checkboxes that count toward progress: one action each, 6 at most. Use subtasks for anything bigger. No long paragraphs, and never fill in a line just to complete the template.`;

export interface NoteCheck {
    // Its number among the task's checkboxes: 1 = first.
    item: number;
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
    items?: unknown[];
}

// Rewrites the checkbox lines of the notes, leaving every other line and all code blocks alone.
export function mapChecks(notes: string, replace: (check: NoteCheck, before: string, line: string) => string): string {
    let item = 0;
    let fence = '';
    return notes.split(/\r?\n/).map((line) => {
        const [, marks, rest] = line.match(FENCE_LINE) ?? [];
        if (fence) {
            if (marks?.startsWith(fence) && !rest.trim()) fence = '';
            return line;
        }
        // A backtick fence cannot have backticks after it: that line is inline code.
        if (marks && !(marks[0] === '`' && rest.includes('`'))) {
            fence = marks;
            return line;
        }
        const check = line.match(CHECK_LINE);
        if (!check) return line;
        item += 1;
        return replace({ item, done: check[2] !== ' ', text: check[3].trim() }, check[1], line);
    }).join('\n');
}

export function noteChecks(notes: unknown): NoteCheck[] {
    const checks: NoteCheck[] = [];
    if (typeof notes === 'string') mapChecks(notes, (check, _before, line) => { checks.push(check); return line; });
    return checks;
}

const setChecks = (notes: string, wanted: (check: NoteCheck) => boolean): string =>
    mapChecks(notes, (check, before, line) => wanted(check) === check.done ? line : `${before}[${wanted(check) ? 'x' : ' '}]${line.slice(before.length + 3)}`);

export function setCheck(notes: string, item: number, done: boolean): string {
    return setChecks(notes, (check) => (check.item === item ? done : check.done));
}

// Tick or clear every checkbox, used when a whole task is marked complete or reopened.
export function setAllChecks(notes: string, done: boolean): string {
    return setChecks(notes, () => done);
}

export function checklistStats(notes: unknown): { done: number; total: number } {
    const checks = noteChecks(notes);
    return { done: checks.filter((check) => check.done).length, total: checks.length };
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

// Added text starts a new paragraph; an added checkbox joins the list it follows.
function append(notes: string, args: NoteArgs): string {
    const text = String(args.text ?? '').trim();
    if (!text) throw new Error('Item text is required.');
    const added = args.checkbox ? `- [${args.done ? 'x' : ' '}] ${text.replace(/\s*\r?\n\s*/g, ' ')}` : text;
    const before = notes.trimEnd();
    if (!before) return added;
    const joins = args.checkbox && LIST_LINE.test(before.slice(before.lastIndexOf('\n') + 1));
    return `${before}${joins ? '\n' : '\n\n'}${added}`;
}

// Shared by the MCP server, CLI, and in-app console: set_notes, add_note, and check_note.
// Changes node.notes in place and returns its checkboxes.
export function editNotes(node: GoalNode, name: string, args: NoteArgs): NoteCheck[] {
    let notes = node.notes ?? '';
    if (name === 'set_notes') {
        notes = String(args.notes ?? '');
    } else if (name === 'add_note') {
        notes = append(notes, args);
    } else if (name === 'check_note') {
        if ((args.item === undefined) === (args.items === undefined)) throw new Error('Pass item for one checkbox, or items for several.');
        const checks = noteChecks(notes);
        const targets = new Set<number>();
        for (const raw of args.items ?? [args.item]) {
            const num = Number(raw);
            const check = Number.isInteger(num) ? checks[num - 1] : undefined;
            if (!check) throw new Error(`Checkbox ${raw} not found. This task has ${checks.length} checkbox(es).`);
            targets.add(check.item);
        }
        notes = setChecks(notes, (check) => (targets.has(check.item) ? (typeof args.done === 'boolean' ? args.done : !check.done) : check.done));
    } else {
        throw new Error(`Unknown notes action: ${name}`);
    }
    if (notes.length > MAX_NOTES_LENGTH) throw new Error(`Notes are limited to ${MAX_NOTES_LENGTH} characters.`);
    if (notes.trim()) node.notes = notes;
    else delete node.notes;
    return noteChecks(node.notes);
}
