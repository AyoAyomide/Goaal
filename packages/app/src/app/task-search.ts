// The task search box (Cmd/Ctrl+K, or the header's search button). The matching itself lives in
// packages/server/src/shared/search.ts, shared with the CLI and MCP server; picking a result calls revealNode().
import { reactive } from 'vue';
import { canOnlyAdd } from './access.ts';
import { card } from './start-page.ts';
import { state } from './store.ts';

export const taskSearch = reactive({ open: false });

// Another dialog, the confirm, or an attachment preview owns the keyboard while it is open.
export function otherDialogOpen(): boolean {
    if (state.ui.dialog || state.ui.confirm) return true;
    return Boolean(document.querySelector('.p-dialog:not(#search-dialog), [role="dialog"][aria-modal="true"]:not(#search-dialog)'));
}

export function openSearch(): boolean {
    if (card.value || otherDialogOpen() || canOnlyAdd.value) return false;
    taskSearch.open = true;
    return true;
}

export function closeSearch(): void {
    taskSearch.open = false;
}
