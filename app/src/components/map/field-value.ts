// v-field-value: keeps an editor <textarea> in step with the store WITHOUT a reactive :value
// binding. Vue re-applies `value` on every re-render, and the store trims what it saves, so a
// bound field would lose trailing spaces and its caret while the user types. Like the legacy
// editor, the field is the source of truth while focused: it is only overwritten when the saved
// text really differs from what the field shows (another device, a split, a removed row), and
// then the caret is put back (clamped) as legacy restoreEditorFocus did.
import type { Directive } from 'vue';
import { singleLine } from '../../app/model.ts';

export function autosizeField(field: HTMLTextAreaElement): void {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
}

// v-field-value:multiline is for notes, which are saved exactly as typed unless blank.
function normalized(value: string, multiline: boolean): string {
    return multiline ? (value.trim() ? value : '') : singleLine(value).trim();
}

export const vFieldValue: Directive<HTMLTextAreaElement, string> = {
    mounted(el, binding) {
        el.value = binding.value;
        autosizeField(el);
    },
    updated(el, binding) {
        const next = binding.value;
        // Unchanged in the store: keep what the user is typing (even a blank title, which the
        // store ignores until the field is left).
        if (next === binding.oldValue) return;
        const focused = document.activeElement === el;
        if (focused && normalized(el.value, binding.arg === 'multiline') === next) return;
        if (!focused && el.value === next) return;
        if (focused) {
            const start = el.selectionStart;
            const end = el.selectionEnd;
            el.value = next;
            el.setSelectionRange(Math.min(start, next.length), Math.min(end, next.length));
        } else {
            el.value = next;
        }
        autosizeField(el);
    },
};
