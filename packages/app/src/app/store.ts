/**
 * ============================================================================
 * GOAAL APP STORE — the contract between app logic and the Vue components
 * ============================================================================
 *
 * One Vue `reactive` object (`state`) plus plain functions (actions) and `computed` getters.
 * Components READ `state`/getters and CALL actions; they never mutate `state.workspace`
 * directly (actions also recompute progress/short IDs, persist the view state and notify the
 * file sync). No DOM rendering happens here: dialogs, toasts and confirms are requested by
 * setting state that the UI renders.
 *
 * Related modules (all under src/app/):
 *   model.ts            pure helpers & types: layoutTree, getDepthTheme, formatCountdown,
 *                       deadlinePreview, toDatetimeLocalValue, describeNode, NODE_WIDTH/HEIGHT,
 *                       TEMPLATE_KEYS, AppNode/AppTab/AppWorkspace types ...
 *   sync.ts             storage keys, legacy migration, view-state persistence, file-sync wiring.
 *   agent.ts            MCP tools / CLI / window.GoalOrganogramAgent + agent-console helpers.
 *   agent-api.ts        the stand-in window.GoalOrganogramAgent that loads agent.ts on first use.
 *   pwa.ts              service worker and online status (`pwaStatusText`, `pwaBadge`).
 *   access.ts           what this person may do in the open workspace (`canEdit`, `isOwner` …). Every action here that
 *                       changes goals asks it first (mayChange).
 *   places.ts           Drafts and the workspaces: the list, switching, moving goals.
 *   sharing.ts          /api/shares client (`sharing` state, create/stop/leave/join, indicator text).
 *   attachments-view.ts reading files, previews (renderMarkdown / highlightCode: SAFE for v-html),
 *                       downloads, labels.
 *   boot.ts             startApp(): starts everything; called from src/main.ts.
 *
 * ----------------------------------------------------------------------------
 * STATE  (`state`, reactive)
 * ----------------------------------------------------------------------------
 *   state.workspace: AppWorkspace
 *       .tabs: AppTab[]            each { id, tree: AppNode, folderId?, viewport: { x, y, scale, initialized } }; can be empty
 *       .folders?: Folder[]        { id, name }; only where there can be folders, so not in Drafts
 *       .activeTabId?: string
 *     AppNode = GoalNode (id, title, completed, collapsed, children, notes, deadline, attachments,
 *     shortId) + computed figures _progress (0-100), _completedLeaves, _totalLeaves.
 *   state.ui.ready: boolean                 false until the first file sync attempt finished (legacy
 *                                           rendered nothing before that; the agent API works earlier).
 *   state.ui.openDetailIds: string[]        node IDs whose editor dropdown is open, oldest first (the
 *                                           newest sits on top: z-index 30 + index). Many can be open.
 *   state.ui.editingTabId: string | null    tab whose title is being renamed inline.
 *   state.ui.dialog: DialogName | null      'templates' | 'deadline' | 'agent' | 'manual' | 'share' | 'join' |
 *                                           'history' | 'settings' | 'guest' | 'account' | 'workspace' | 'people' | 'move'.
 *   state.ui.deadlineTabId: string | null   the goal the deadline dialog edits (captured on open).
 *   state.ui.confirm: ConfirmRequest | null { id, title, message, confirmLabel, danger } — show a confirm dialog;
 *                                           call confirmAccept() / confirmCancel().
 *   state.ui.toast: Toast | null            { id, message } — the single toast (#toast); auto-clears after
 *                                           2200 ms, a new message replaces the old one. Also onNotify().
 *   state.ui.saveStatus: { message, state } #save-status text; state 'connecting' | 'saved' | 'pending' | 'offline' | 'error'.
 *                                           Starts as 'Connecting to saved goals…'.
 *   state.ui.attachRequestNodeId            set by requestAttach(): the open editor of that node should click
 *                                           its hidden file input, then call clearAttachRequest().
 *   state.ui.attachingNodeIds: string[]     nodes with an attach in progress (button shows 'Attaching…').
 *   state.ui.viewportSize: { width, height } size of the map viewport; the canvas must keep it updated
 *                                           (setViewportSize) — centerTree() fits the tree into it.
 *   state.ui.panning: boolean               a mouse/touch pan is in progress (pauses the file sync).
 *   state.ui.now: number                    Date.now(), ticking every second (for live countdowns).
 *   state.ui.theme: 'light' | 'dark'        current theme (class "dark" on <html>).
 *   state.ui.canUndo / canRedo: boolean     whether undo() / redo() have a step to take.
 *   state.ui.highlightNodeId: string | null the card revealNode() just showed; cleared after a moment.
 *   state.ui.overview                       whether the overview of this place is open, and in which folder (overview.ts).
 *   state.ui.folderDialog                   what the folder dialog asks for: a new folder (for a goal), or a new name.
 *   state.ui.movingTabId: string | null     the goal that the "Move to…" dialog moves.
 *   state.ui.notice: string | null          a message that stays until it is closed (Notice.vue).
 *   state.pwa: { online, offlineState, updateReady } — see pwa.ts for derived text.
 *
 * ----------------------------------------------------------------------------
 * GETTERS  (Vue computed refs; use `.value` in script, auto-unwrapped in templates if exposed)
 * ----------------------------------------------------------------------------
 *   activeTab            ComputedRef<AppTab>          active goal tab (falls back to the first tab). Without goals it is
 *                                                     an empty stand-in that is never saved: see hasGoal.
 *   hasGoal              ComputedRef<boolean>         whether there is any goal.
 *   goalGroups           ComputedRef<GoalGroup[]>     the goals as the list shows them: each folder with its goals, then
 *                                                     the goals in no folder.
 *   activeLayout         ComputedRef<TreeLayout>      card positions {node,x,y,depth} + connectors {key,d,stroke}
 *                                                     + svg width/height, for the active tree.
 *   activeStats          ComputedRef<ProgressStats>   root progress; header shows `${progress}% complete`.
 *   rootCountdown        ComputedRef<Countdown|null>  active goal deadline countdown (label, badgeClass), live.
 *   canCloseTabs         ComputedRef<boolean>         whether goals can be deleted: by the owner, and with an
 *                                                     older server not the last one (no close buttons otherwise).
 *   zoomLabel            ComputedRef<string>          e.g. '100%'.
 *   worldTransform       ComputedRef<string>          CSS transform for the world layer.
 *   isDark               ComputedRef<boolean>
 *   findNode(nodeId)     FoundNode | null             { node, parent } in any tab.
 *   isDetailsOpen(id) / detailsLayer(id)              dropdown open? and its z-index (30 + order).
 *
 * ----------------------------------------------------------------------------
 * ACTIONS
 * ----------------------------------------------------------------------------
 * Feedback
 *   showToast(message)                        show the toast (also used by every module for notices).
 *   onNotify(listener) -> unsubscribe         listen to every toast message (e.g. to mirror into PrimeVue Toast).
 *   copyText(text, label = 'Copied')          clipboard with execCommand fallback; toasts label or failure text.
 *   requestConfirm(title, message, onConfirm, confirmLabel?, danger?)   ask before a destructive action.
 *   confirmAccept() / confirmCancel()         answer the pending confirm.
 *   openDialog(name) / closeDialog()          show/hide a dialog (only one at a time).
 *   toggleTheme()                             flip light/dark, persisted in localStorage 'goal_organogram_theme'.
 * Undo
 *   undo() / redo()                           step through the changes made here, keeping changes that arrived
 *                                             from elsewhere; shows the goal that changed.
 * Goal tabs
 *   selectTab(tabId)                          activate a tab (centers it if never fitted).
 *   moveTab(tabId, toIndex) -> boolean        reorder; false if nothing moved.
 *   moveTabBy(tabId, delta) -> boolean        Alt+Shift+ArrowLeft/Right (delta -1/+1). Re-focus the tab after.
 *   dropTab(draggedId, targetId, after)       drag & drop onto target (after = dropped on its right half), and into
 *                                             the folder of the target; toasts 'Goal tab moved'.
 *   startRenameTab(tabId) / commitRenameTab(tabId, value) / cancelRenameTab()
 *                                             inline rename (dblclick; Enter/blur commits, Escape cancels).
 *   closeTab(tabId)                           confirm 'Close Goal Tab', then remove; toast 'Goal tab closed'.
 *   createGoal({ template?, title?, deadline? }) -> CreateGoalResult   (agent create_goal)
 *   createGoalFromTemplate(templateKey, deadlineInput)   template dialog choice (deadlineInput = the
 *                                             datetime-local value or ''); closes dialog, toast 'New goal tab created'.
 * Folders
 *   createFolder(name, tabId?) -> id | null   make a folder, and put a goal in it.
 *   renameFolder(id, name) / moveFolderBy(id, delta) / dropFolder(draggedId, targetId, after)
 *   removeFolder(id)                          after a question: delete the folder with its goals (owner only).
 *   putInFolder(tabId, folderId | null)       into a folder, or out of it.
 *   showOverview(folderId?) / hideOverview()  open the overview, or go back to the goal. Opening a goal closes it.
 * Deadline dialog
 *   openDeadlineDialog()                      open for the active goal (card calendar button / menu).
 *   saveDeadline(inputValue) / clearDeadline()   save from the datetime-local value or clear; closes + toasts.
 * Tasks (cards)
 *   toggleNodeDetails(nodeId) / openNodeDetails(nodeId) / closeNodeDetails(nodeId) / closeAllNodeDetails()
 *                                             editor dropdowns; Escape (global keydown) → closeAllNodeDetails().
 *   toggleNodeCompletion(nodeId, by?)         mark node + subtree (incl. checkboxes) done/open.
 *   assignNode(nodeId, assignee | null)       say who should do it (see task-people.ts).
 *   addChildTask(parentId) -> string | null   adds 'New Action Item', expands parent, opens its editor; returns
 *                                             the new id (focus + select its title field).
 *   deleteNode(nodeId)                        confirm 'Delete Branch' when it has sub-tasks; toast 'Task removed'.
 *   toggleCollapsed(nodeId)                   collapse / expand a branch.
 *   copyShortId(nodeId)                       copies e.g. 'gl_kfm12', toast 'gl_kfm12 copied'.
 *   revealNode(nodeId) -> boolean             show a task in any goal: switch tab, expand its parents, pan to it,
 *                                             highlight it briefly (search, task links). false if not found.
 *   copyNodeDetails(nodeId)                   copies describeNode() text, toast 'Task details copied'.
 *   requestAttach(nodeId) / clearAttachRequest()   card "Attach files" button (opens editor + file picker).
 * Task editor (notes = plain text or Markdown)
 *   setNodeTitle(nodeId, value) -> string     typed title; line breaks collapsed (return value = what the field
 *                                             should show); ignored while blank (on blur, reset field to node.title).
 *   setNotes(nodeId, value)                   typed notes (plain text or Markdown), saved exactly as written.
 *   setNoteCheck(nodeId, item, done)          tick / untick a checkbox by its number (1 = first).
 * Attachments
 *   attachFiles(nodeId, files: File[]) -> Promise<void>  validate count, read/upload, commit; toasts result or error.
 *   removeAttachment(nodeId, attachmentId)    remove one; toasts errors.
 *   commitAttachments(nodeId, list)           low level: validate + goal limit, then save (throws).
 * Map viewport
 *   setViewportSize(width, height)            keep in sync with the viewport element (ResizeObserver).
 *   zoomIn() / zoomOut()                      ±0.15.
 *   setZoom(scale, anchor?)                   clamp 0.25–2.2; anchor {x, y} in viewport-local px keeps that point.
 *   centerTree(markInitialized = false)       fit + center the active tree.
 *   startPan(clientX, clientY) / movePan(clientX, clientY) / endPan()   mouse or one-finger drag on the background.
 *   panTo(x, y)                               set the pan offset (saves).
 *   ensureViewInitialized()                   center the active tab if it was never fitted (after mount / ready).
 * Workspace
 *   exportWorkspaceFile() -> Promise<void>    download goaal-workspace.json (images inlined).
 *   importWorkspaceFile(file: File)           replace all goals with a backup, after asking (32 MB max, ID + attachment validation).
 *   exportGoalFile() -> Promise<void>         download the active goal, named after it (images inlined).
 *   importGoalFile(file: File)                add the goal in a file as a new tab.
 *   applySharedWorkspace(workspace)           goals from file sync / other tabs (keeps local cameras).
 *   replaceWorkspace(workspace)               replace everything (import), then save.
 *   startSync() -> Promise<void>              begin file sync (called by boot.ts).
 * ============================================================================
 */
import { computed, reactive, toRaw, watch } from 'vue';
import { changeGoalCode, relinkCopies } from '../../../server/src/shared/task-links.ts';
import { assignShortIds, keepLastNumber, lastNumberOf } from '../../../server/src/shared/short-ids.ts';
import { MAX_NOTES_LENGTH, setCheck } from '../../../server/src/shared/task-notes.ts';
import { recordWorker } from '../../../server/src/shared/task-people.ts';
import { saveChoice, THEME } from '../choice.ts';
import { apiFetch, inCloud } from '../local-api.ts';
import { markSubtree, setReviewStep, setTaskState, taskStates, usesReview } from '../../../server/src/shared/task-state.ts';
import { attachmentLoaded, validAttachments, validateTreeAttachments, MAX_ATTACHMENTS, MAX_GOAL_BYTES, MAX_WORKSPACE_BYTES } from '../../../server/src/shared/attachments.ts';
import { deleteFolder, MAX_FOLDER_NAME, settleFolders, validFolders } from '../../../server/src/shared/folders.ts';
import { goalFile, openGoalFile } from '../../../server/src/shared/goal-file.ts';
import type { OpenedFile } from '../../../server/src/shared/goal-file.ts';
import { sharedWorkspace } from '../workspace-sync.ts';
import type { SyncState, WorkspaceSync } from '../workspace-sync.ts';
import type { Attachment, Folder, GoalNode, GoalPreview, Workspace } from '../../../server/src/shared/types.ts';
import { t } from '../i18n/index.ts';
import { access, canEdit, isOwner } from './access.ts';
import { guest } from './guest.ts';
import { keepRefused } from './refused.ts';
import { removeOpenCopy } from './copies.ts';
import {
    TEMPLATE_TREES, NODE_HEIGHT, NODE_WIDTH, TOP_OFFSET, MIN_SCALE, MAX_SCALE, ZOOM_STEP,
    cloneWithFreshIds, computeProgress, countDescendants, createTabObject, describeNode, findNodeAndParent,
    formatCountdown, generateId, layoutTree, normalizeDeadline, singleLine,
    markImportedRules, validateTreeIds, validateTreeTitles,
} from './model.ts';
import type { AppNode, AppTab, AppWorkspace, CloneSource, Countdown, FoundNode, ProgressStats, TreeLayout } from './model.ts';
import { cachedWorkspace, loadInitialWorkspace, mergeSharedWorkspace, saveViewState, startWorkspaceSync } from './sync.ts';
import { createHistory } from './history.ts';
import { inlineImages, readAttachment, storeImages } from './attachments-view.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DialogName = 'templates' | 'deadline' | 'agent' | 'manual' | 'share' | 'join' | 'history' | 'settings' | 'guest' | 'account' | 'workspace' | 'people' | 'move';

export interface ConfirmRequest {
    id: number;
    title: string;
    message: string;
    confirmLabel: string;
    // A red button, for an action that removes something.
    danger: boolean;
}

export interface Toast {
    id: number;
    message: string;
}

export type SaveState = SyncState | 'connecting';
export type ThemeName = 'light' | 'dark';
export type OfflineState = 'pending' | 'dev' | 'ready' | 'failed' | 'insecure';

export interface PwaState {
    online: boolean;
    offlineState: OfflineState;
    updateReady: boolean;
}

export interface UiState {
    ready: boolean;
    openDetailIds: string[];
    editingTabId: string | null;
    dialog: DialogName | null;
    deadlineTabId: string | null;
    confirm: ConfirmRequest | null;
    toast: Toast | null;
    saveStatus: { message: string; state: SaveState };
    attachRequestNodeId: string | null;
    attachingNodeIds: string[];
    viewportSize: { width: number; height: number };
    panning: boolean;
    wheelZoom: boolean;
    hideGridDots: boolean;
    now: number;
    theme: ThemeName;
    canUndo: boolean;
    canRedo: boolean;
    highlightNodeId: string | null;
    overview: { open: boolean; folderId: string | null };
    folderDialog: { id?: string; tabId?: string } | null;
    movingTabId: string | null;
    notice: string | null;
}

export interface GoalGroup { folder: Folder | null; tabs: AppTab[] }

export interface AppState {
    workspace: AppWorkspace;
    ui: UiState;
    pwa: PwaState;
}

export interface CreateGoalArgs {
    template?: string;
    title?: string;
    deadline?: string | null;
}

export interface CreateGoalResult { tabId: string; rootId: string; title: string; deadline?: string | null }

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const WHEEL_ZOOM_KEY = 'goal_organogram_wheel_zoom';
const HIDE_GRID_DOTS_KEY = 'goal_organogram_hide_grid_dots';
const TOAST_MS = 2200;

function initialWorkspace(): AppWorkspace {
    let workspace = loadInitialWorkspace();
    assignShortIds(workspace);
    const cached = cachedWorkspace();
    if (cached) workspace = mergeSharedWorkspace(workspace, cached);
    for (const tab of workspace.tabs) computeProgress(tab.tree);
    return workspace;
}

function initialTheme(): ThemeName {
    return typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

function initialWheelZoom(): boolean {
    try { return localStorage.getItem(WHEEL_ZOOM_KEY) === 'true'; } catch { return false; }
}

function initialHideGridDots(): boolean {
    try { return localStorage.getItem(HIDE_GRID_DOTS_KEY) === 'true'; } catch { return false; }
}

// It stays open when the page loads again, also for another place: PlaceOverview.vue opens those.
const OVERVIEW_KEY = 'goaal.overview';
function storedOverview(): UiState['overview'] {
    try {
        const found = JSON.parse(sessionStorage.getItem(OVERVIEW_KEY) ?? 'null') as { folderId?: unknown } | null;
        return { open: found !== null, folderId: typeof found?.folderId === 'string' ? found.folderId : null };
    } catch { return { open: false, folderId: null }; }
}

export const state: AppState = reactive<AppState>({
    workspace: initialWorkspace(),
    ui: {
        ready: false,
        openDetailIds: [],
        editingTabId: null,
        dialog: null,
        deadlineTabId: null,
        confirm: null,
        toast: null,
        saveStatus: { message: 'Connecting to saved goals…', state: 'connecting' },
        attachRequestNodeId: null,
        attachingNodeIds: [],
        viewportSize: { width: window.innerWidth, height: window.innerHeight },
        panning: false,
        wheelZoom: initialWheelZoom(),
        hideGridDots: initialHideGridDots(),
        now: Date.now(),
        theme: initialTheme(),
        canUndo: false,
        canRedo: false,
        highlightNodeId: null,
        overview: storedOverview(),
        folderDialog: null,
        movingTabId: null,
        notice: null,
    },
    pwa: {
        online: navigator.onLine,
        offlineState: import.meta.env.PROD ? 'pending' : 'dev',
        updateReady: false,
    },
});

let workspaceSync: WorkspaceSync | undefined;

// ---------------------------------------------------------------------------
// Getters
// ---------------------------------------------------------------------------

// Stands in for the open goal where there is none. It is in no list, so nothing done to it is ever saved.
const NO_GOAL: AppTab = reactive({ id: '', tree: { id: '', title: '', completed: false, collapsed: false, children: [] }, viewport: { x: 0, y: 0, scale: 1, initialized: true } });

export const hasGoal = computed(() => state.workspace.tabs.length > 0);

export const activeTab = computed<AppTab>(() =>
    state.workspace.tabs.find((tab) => tab.id === state.workspace.activeTabId) || state.workspace.tabs[0] || NO_GOAL);

export const goalGroups = computed<GoalGroup[]>(() => {
    const { tabs, folders = [] } = state.workspace;
    const ids = new Set(folders.map(({ id }) => id));
    return [
        ...folders.map(folder => ({ folder, tabs: tabs.filter(tab => tab.folderId === folder.id) })),
        { folder: null, tabs: tabs.filter(tab => !tab.folderId || !ids.has(tab.folderId)) },
    ];
});

export const activeLayout = computed<TreeLayout>(() => layoutTree(activeTab.value.tree));

export const activeStats = computed<ProgressStats>(() => {
    const root = activeTab.value.tree;
    return { progress: root._progress ?? 0, completedLeaves: root._completedLeaves ?? 0, totalLeaves: root._totalLeaves ?? 0 };
});

export const rootCountdown = computed<Countdown | null>(() => formatCountdown(activeTab.value.tree.deadline, state.ui.now));

// Goaal on a computer comes with its own page. Only an older server online refuses to save no goals at all.
const mayBeEmpty = (): boolean => !inCloud || guest.workspaces !== false;
export const canCloseTabs = computed(() => canEdit.value && isOwner.value && (state.workspace.tabs.length > 1 || mayBeEmpty()));

export const zoomLabel = computed(() => `${Math.round(activeTab.value.viewport.scale * 100)}%`);

export const worldTransform = computed(() => {
    const vp = activeTab.value.viewport;
    return `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.scale})`;
});

export const isDark = computed(() => state.ui.theme === 'dark');

export function findNode(nodeId: string | null | undefined): FoundNode | null {
    for (const tab of state.workspace.tabs) {
        const found = findNodeAndParent(tab.tree, nodeId);
        if (found) return found;
    }
    return null;
}

export function findTabOf(nodeId: string): AppTab | undefined {
    return state.workspace.tabs.find(tab => findNodeAndParent(tab.tree, nodeId));
}

export function isDetailsOpen(nodeId: string): boolean {
    return state.ui.openDetailIds.includes(nodeId);
}

// z-index of an open editor dropdown's card: the most recently opened sits on top.
export function detailsLayer(nodeId: string): number {
    const index = state.ui.openDetailIds.indexOf(nodeId);
    return index < 0 ? 0 : 30 + index;
}

// The active tab, repairing activeTabId if it points nowhere (legacy getActiveTab).
export function getActiveTab(): AppTab {
    const found = state.workspace.tabs.find((tab) => tab.id === state.workspace.activeTabId);
    if (found) return found;
    state.workspace.activeTabId = state.workspace.tabs[0]?.id;
    return state.workspace.tabs[0] ?? NO_GOAL;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

// Recomputes progress and short IDs for every goal.
function refreshDerived(): void {
    assignShortIds(state.workspace);
    for (const tab of state.workspace.tabs) computeProgress(tab.tree);
}

const history = createHistory(toRaw(state.workspace));

function refreshHistoryState(): void {
    state.ui.canUndo = history.canUndo();
    state.ui.canRedo = history.canRedo();
}

// Whether goals can be changed here. Says why not when someone tries.
export function mayChange(): boolean {
    if (!canEdit.value) showToast(t('access.look'));
    return canEdit.value;
}

// Someone who may only look can still open and close branches. That stays on this page: here is how the goals have it.
const folds = new Map<string, boolean | undefined>();

function eachNode(tabs: Workspace['tabs'], visit: (node: GoalNode) => void): void {
    const walk = (node: GoalNode): void => { visit(node); node.children?.forEach(walk); };
    for (const { tree } of tabs) walk(tree);
}

function setCollapsed(node: GoalNode, collapsed: boolean): void {
    if (!canEdit.value && !folds.has(node.id)) folds.set(node.id, node.collapsed);
    node.collapsed = collapsed;
}

// The goals without what this page only shows.
function goalsAsKept(): Workspace {
    const workspace = sharedWorkspace(state.workspace);
    if (folds.size) eachNode(workspace.tabs, node => {
        if (!folds.has(node.id)) return;
        const collapsed = folds.get(node.id);
        if (collapsed === undefined) delete (node as Partial<GoalNode>).collapsed;
        else node.collapsed = collapsed;
    });
    return workspace;
}

// Puts goals from elsewhere on the page, with the branches as they are shown here.
function showGoals(incoming: Workspace): void {
    const shown = new Map<string, boolean>();
    if (folds.size) eachNode(state.workspace.tabs, node => { if (folds.has(node.id)) shown.set(node.id, node.collapsed === true); });
    state.workspace = mergeSharedWorkspace(state.workspace, incoming);
    folds.clear();
    if (shown.size && !canEdit.value) eachNode(state.workspace.tabs, node => { if (shown.has(node.id)) setCollapsed(node, shown.get(node.id)!); });
}

function keepView(): void {
    if (!access.read) return;
    saveViewState(state.workspace);
}

// After every change: derived figures, undo history, view state, and the file sync.
// `field` names the field being typed in, so a run of typing is undone in one step.
export function saveWorkspace(field?: string): void {
    if (!canEdit.value) {
        // Every action asks first. This is for one that forgot: the goals go back to how they were.
        const saved = history.before(goalsAsKept());
        if (saved) {
            showGoals(saved);
            refreshDerived();
            showToast(t('access.look'));
        }
        keepView();
        return;
    }
    refreshDerived();
    history.record(toRaw(state.workspace), field);
    refreshHistoryState();
    keepView();
    workspaceSync?.changed();
}

function applyHistory(result: ReturnType<typeof history.undo>): void {
    if (result === 'owner-only') showToast(t('access.ownerOnly'));
    else if (result) {
        const { workspace, changedTabIds } = result;
        const last = new Map(state.workspace.tabs.map(tab => [tab.id, lastNumberOf(tab.tree)]));
        for (const { id, tree } of workspace.tabs) keepLastNumber(tree, last.get(id) ?? 0);
        showGoals(workspace);
        // Show the goal that changed.
        if (changedTabIds.length && !changedTabIds.includes(state.workspace.activeTabId ?? '')) {
            state.workspace.activeTabId = changedTabIds[0];
        }
        refreshDerived();
        keepView();
        workspaceSync?.changed();
        ensureViewInitialized();
    }
    refreshHistoryState();
}

export function undo(): void { if (mayChange()) applyHistory(history.undo(isOwner.value)); }
export function redo(): void { if (mayChange()) applyHistory(history.redo(isOwner.value)); }

export function applySharedWorkspace(incoming: Workspace, restored = false): void {
    showGoals(incoming);
    refreshDerived();
    if (restored) {
        history.record(toRaw(state.workspace));
        refreshHistoryState();
    } else history.follow(folds.size ? goalsAsKept() : toRaw(state.workspace));
    keepView();
}

// This person may not read the goals anymore: they go from the page and from this browser at once. What was not saved is
// kept apart, so that they can still take it with them (refused.ts).
const hiddenListeners = new Set<() => void>();
export function whenGoalsHidden(listener: () => void): void { hiddenListeners.add(listener); }

let isHidden = false;
function hideGoals(): void {
    if (isHidden) return;
    isHidden = true;
    const unsaved = workspaceSync?.forget();
    if (unsaved) keepRefused(unsaved, access.gone ? 'no-workspace' : 'no-read');
    folds.clear();
    state.workspace = { tabs: [], ...(state.workspace.folders ? { folders: [] } : {}) };
    history.follow(toRaw(state.workspace));
    history.clear();
    refreshHistoryState();
    Object.assign(state.ui, { openDetailIds: [], editingTabId: null, attachRequestNodeId: null, highlightNodeId: null, folderDialog: null, movingTabId: null, panning: false });
    closeDialog();
    confirmCancel();
    void removeOpenCopy();
    hiddenListeners.forEach(listener => listener());
}

function followAccess(): void {
    watch(() => access.read && !access.gone, canRead => { if (canRead) isHidden = false; else hideGoals(); }, { flush: 'sync' });
    watch(canEdit, can => {
        if (can) {
            // What was open only here is as the goals have it again, or it would be saved as a change.
            if (folds.size) { applySharedWorkspace(goalsAsKept()); }
            return;
        }
        Object.assign(state.ui, { editingTabId: null, folderDialog: null, movingTabId: null });
        if (state.ui.dialog && ['templates', 'deadline', 'move', 'join'].includes(state.ui.dialog)) closeDialog();
        confirmCancel();
        // Finds what was not saved yet: see onRefused.
        workspaceSync?.changed();
    }, { flush: 'sync' });
}

// Whether these goals were ever read. Without that, an empty page does not mean that there are none.
export const areGoalsLoaded = (): boolean => workspaceSync?.isLoaded() ?? false;
// Whether this browser has everything that is not saved yet, so that the page can close.
export const areChangesKept = (): boolean => workspaceSync?.isKept() ?? true;

export async function flushGoalChanges(): Promise<void> {
    if (!workspaceSync) throw new Error('Wait for your goals to load.');
    await workspaceSync.flush();
}

export async function restoreGoal(id: string, preview: GoalPreview): Promise<void> {
    if (!workspaceSync || activeTab.value.id !== id) throw new Error('Open history again for the current goal.');
    if (!canEdit.value) throw new Error(t('access.look'));
    await workspaceSync.restoreGoal(id, preview);
    if (activeTab.value.id === id) {
        closeAllNodeDetails();
        centerTree(true);
    }
    closeDialog();
    showToast('Goal restored. Use Undo to go back.');
}

export function replaceWorkspace(workspace: AppWorkspace): void {
    // It removes all goals that are here.
    if (!mayChange() || !isOwner.value) return;
    // Drafts have no folders: there the goals of a backup come without them.
    if (!state.workspace.folders) delete workspace.folders;
    else workspace.folders ??= [];
    settleFolders(workspace);
    state.workspace = workspace;
    saveWorkspace();
}

export async function startSync(): Promise<void> {
    followAccess();
    await startWorkspaceSync({
        getWorkspace: goalsAsKept,
        applyWorkspace: applySharedWorkspace,
        canRead: () => access.read && !access.gone,
        canSave: () => canEdit.value,
        onHidden: hideGoals,
        onRefused: unsaved => keepRefused(unsaved, 'no-write'),
        onDropped: unsaved => keepRefused(unsaved, 'gone-goal'),
        mayBeEmpty,
        // Legacy also listed an editing node ID, which was never set.
        isEditing: () => Boolean(state.ui.editingTabId || state.ui.panning),
        onStatus: (message, syncState) => {
            state.ui.saveStatus = { message, state: syncState };
        },
    }, created => { workspaceSync = created; });
    // Assigning short IDs to synced goals may have changed them.
    refreshDerived();
    history.follow(folds.size ? goalsAsKept() : toRaw(state.workspace));
    state.ui.ready = true;
    // Live 1-second countdown tick for deadlines
    setInterval(() => { state.ui.now = Date.now(); }, 1000);
}

// ---------------------------------------------------------------------------
// Feedback: toasts, clipboard, confirms, dialogs, theme
// ---------------------------------------------------------------------------

type NotifyListener = (message: string) => void;
const notifyListeners = new Set<NotifyListener>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastId = 0;

export function showToast(message: string): void {
    state.ui.toast = { id: ++toastId, message };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.ui.toast = null; }, TOAST_MS);
    notifyListeners.forEach(listener => listener(message));
}

export function onNotify(listener: NotifyListener): () => void {
    notifyListeners.add(listener);
    return () => notifyListeners.delete(listener);
}

export async function copyText(text: string, label = 'Copied'): Promise<boolean> {
    let ok = false;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            ok = true;
        }
    } catch { /* fall back below */ }
    if (!ok) {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        document.body.removeChild(helper);
    }
    showToast(ok ? label : 'Could not copy. Select the text and copy it manually.');
    return ok;
}

let confirmId = 0;
let pendingConfirm: (() => void) | null = null;

export function requestConfirm(title: string, message: string, onConfirm: () => void, confirmLabel = 'Confirm', danger = true): void {
    pendingConfirm = onConfirm;
    state.ui.confirm = { id: ++confirmId, title, message, confirmLabel, danger };
}

export function confirmAccept(): void {
    const callback = pendingConfirm;
    pendingConfirm = null;
    state.ui.confirm = null;
    if (callback) callback();
}

export function confirmCancel(): void {
    pendingConfirm = null;
    state.ui.confirm = null;
}

export function openDialog(name: DialogName): void {
    state.ui.dialog = name;
}

export function closeDialog(): void {
    state.ui.dialog = null;
    state.ui.deadlineTabId = null;
    state.ui.movingTabId = null;
}

let themePreference: string | null = null;

function applyTheme(): void {
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const dark = themePreference === 'dark' || (themePreference !== 'light' && system.matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#090A0D' : '#059669');
    state.ui.theme = dark ? 'dark' : 'light';
}

// Same rules as src/theme.ts (which applies the theme before first paint): a stored
// 'light'/'dark' preference wins, otherwise follow the system; other tabs' changes apply too.
export function initTheme(): void {
    try { themePreference = localStorage.getItem(THEME); } catch { /* Use the system theme. */ }
    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
    window.addEventListener('storage', event => {
        if (event.key === THEME || event.key === null) {
            themePreference = event.newValue;
            applyTheme();
        }
    });
}

export function toggleTheme(): void {
    themePreference = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    try { saveChoice(THEME, themePreference); } catch { /* Keep the choice for this visit. */ }
    applyTheme();
}

// ---------------------------------------------------------------------------
// Viewport
// ---------------------------------------------------------------------------

export function setViewportSize(width: number, height: number): void {
    state.ui.viewportSize = { width, height };
}

export function toggleWheelZoom(): void {
    state.ui.wheelZoom = !state.ui.wheelZoom;
    try { localStorage.setItem(WHEEL_ZOOM_KEY, String(state.ui.wheelZoom)); } catch { /* Session only. */ }
}

export function toggleHideGridDots(): void {
    state.ui.hideGridDots = !state.ui.hideGridDots;
    try { localStorage.setItem(HIDE_GRID_DOTS_KEY, String(state.ui.hideGridDots)); } catch { /* Session only. */ }
}

export function centerTree(markInitialized = false): void {
    if (!hasGoal.value) return;
    const tab = getActiveTab();
    const { minX, maxX, minY, maxY } = layoutTree(tab.tree).bounds;
    const vw = state.ui.viewportSize.width;
    const vh = state.ui.viewportSize.height;
    const treeW = Math.max(1, maxX - minX);
    const treeH = Math.max(1, maxY - minY);

    const availW = Math.max(240, vw - 80);
    const availH = Math.max(200, vh - TOP_OFFSET - 80);
    const fitScale = Math.min(1, Math.max(0.35, Math.min(availW / treeW, availH / treeH)));

    tab.viewport.scale = Number(fitScale.toFixed(2));
    tab.viewport.x = Math.round((vw - treeW * tab.viewport.scale) / 2 - minX * tab.viewport.scale);
    // Maps grow downwards: a small one sits near the top, with room below for open tasks and new ones.
    const gapAbove = Math.min(48, Math.max(16, (availH - treeH * tab.viewport.scale) / 2));
    tab.viewport.y = Math.round(TOP_OFFSET + gapAbove - minY * tab.viewport.scale);
    if (markInitialized) {
        tab.viewport.initialized = true;
    }
    saveWorkspace();
}

// anchor: a point in viewport-local pixels (clientX - viewportRect.left, clientY - rect.top)
// that stays put while zooming (mouse wheel position, pinch midpoint).
export function setZoom(nextScale: number, anchor?: { x: number; y: number }): void {
    const vp = getActiveTab().viewport;
    // Keep sub-percent changes from slow trackpad pinches. Only the label rounds to a percent.
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(nextScale.toFixed(5))));
    if (anchor) {
        const worldX = (anchor.x - vp.x) / vp.scale;
        const worldY = (anchor.y - vp.y) / vp.scale;
        vp.scale = clamped;
        vp.x = anchor.x - worldX * vp.scale;
        vp.y = anchor.y - worldY * vp.scale;
    } else {
        vp.scale = clamped;
    }
    vp.initialized = true;
    // Camera changes are local. Avoid recomputing every goal for every pinch event.
    keepView();
}

export function zoomIn(): void { setZoom(getActiveTab().viewport.scale + ZOOM_STEP); }
export function zoomOut(): void { setZoom(getActiveTab().viewport.scale - ZOOM_STEP); }

const panStart = { x: 0, y: 0 };

export function startPan(clientX: number, clientY: number): void {
    const vp = getActiveTab().viewport;
    state.ui.panning = true;
    panStart.x = clientX - vp.x;
    panStart.y = clientY - vp.y;
}

export function movePan(clientX: number, clientY: number): void {
    if (!state.ui.panning) return;
    const vp = getActiveTab().viewport;
    vp.x = clientX - panStart.x;
    vp.y = clientY - panStart.y;
    vp.initialized = true;
}

export function panBy(dx: number, dy: number): void {
    const vp = getActiveTab().viewport;
    vp.x += dx;
    vp.y += dy;
    vp.initialized = true;
}

export function endPan(): void {
    if (!state.ui.panning) return;
    state.ui.panning = false;
    keepView();
}

export function panTo(x: number | undefined, y: number | undefined): void {
    const vp = getActiveTab().viewport;
    if (typeof x === 'number') vp.x = x;
    if (typeof y === 'number') vp.y = y;
    vp.initialized = true;
    keepView();
}

export function ensureViewInitialized(): void {
    if (!getActiveTab().viewport.initialized) centerTree(true);
}

// ---------------------------------------------------------------------------
// Goal tabs
// ---------------------------------------------------------------------------

// Activates a tab (agent switch_goal and tab clicks). Returns the tab, or undefined if unknown.
export function activateTab(tabId: string | undefined): AppTab | undefined {
    const target = state.workspace.tabs.find((t) => t.id === tabId);
    if (!target) return undefined;
    hideOverview();
    state.workspace.activeTabId = target.id;
    state.ui.editingTabId = null;
    saveWorkspace();
    if (!target.viewport.initialized) centerTree(true);
    return target;
}

export function selectTab(tabId: string): void {
    hideOverview();
    if (state.workspace.activeTabId === tabId) return;
    activateTab(tabId);
}

export function moveTab(tabId: string, toIndex: number): boolean {
    const tabs = state.workspace.tabs;
    const fromIndex = tabs.findIndex(tab => tab.id === tabId);
    if (fromIndex < 0) return false;
    const target = Math.max(0, Math.min(toIndex, tabs.length - 1));
    if (target === fromIndex) return false;
    if (!mayChange()) return false;
    const [tab] = tabs.splice(fromIndex, 1);
    tabs.splice(target, 0, tab);
    saveWorkspace();
    return true;
}

export function moveTabBy(tabId: string, delta: number): boolean {
    // Past the next goal of the same folder.
    const siblings = goalGroups.value.find(({ tabs }) => tabs.some(tab => tab.id === tabId))?.tabs ?? [];
    const next = siblings[siblings.findIndex(tab => tab.id === tabId) + delta];
    return next ? moveTab(tabId, state.workspace.tabs.findIndex(tab => tab.id === next.id)) : false;
}

// Puts a goal where another one is, also in the folder of that one. One step to undo.
export function dropTab(draggedId: string, targetId: string, after: boolean): void {
    const { tabs } = state.workspace;
    const fromIndex = tabs.findIndex(tab => tab.id === draggedId);
    const target = tabs.find(tab => tab.id === targetId);
    if (fromIndex < 0 || !target || draggedId === targetId || !mayChange()) return;
    const [dragged] = tabs.splice(fromIndex, 1);
    const isMoved = dragged!.folderId !== target.folderId;
    setFolder(dragged!, target.folderId);
    const toIndex = tabs.findIndex(tab => tab.id === targetId) + (after ? 1 : 0);
    tabs.splice(toIndex, 0, dragged!);
    if (toIndex === fromIndex && !isMoved) return;
    saveWorkspace();
    showToast('Goal tab moved');
}

export function startRenameTab(tabId: string): void {
    if (!mayChange()) return;
    state.ui.editingTabId = tabId;
}

export function commitRenameTab(tabId: string, value: string): void {
    const tab = state.workspace.tabs.find((goal) => goal.id === tabId);
    if (tab && canEdit.value) {
        const val = value.trim();
        if (val) tab.tree.title = val;
    }
    state.ui.editingTabId = null;
    saveWorkspace();
}

// When a shared goal has the same letters as one of yours (GoalClash.vue).
export function giveGoalNewLetters(tabId: string): void {
    if (!mayChange()) return;
    changeGoalCode(state.workspace, tabId);
    saveWorkspace();
    const tree = state.workspace.tabs.find(tab => tab.id === tabId)?.tree;
    if (tree) showToast(`${tree.title} is now ${tree.shortId}`);
}

export function cancelRenameTab(): void {
    state.ui.editingTabId = null;
}

// Removes a tab. Returns false if it was not removed.
export function removeTab(tabId: string | undefined): boolean {
    if (!canCloseTabs.value) return false;
    if (!state.workspace.tabs.some((tab) => tab.id === tabId)) return false;
    state.workspace.tabs = state.workspace.tabs.filter((tab) => tab.id !== tabId);
    if (state.workspace.activeTabId === tabId) {
        state.workspace.activeTabId = state.workspace.tabs[0]?.id;
    }
    saveWorkspace();
    ensureViewInitialized();
    return true;
}

export function closeTab(tabId: string): void {
    const tab = state.workspace.tabs.find((goal) => goal.id === tabId);
    if (!tab || !canCloseTabs.value) return;
    requestConfirm(
        'Close Goal Tab',
        `Remove "${tab.tree.title}" and all of its tasks from your workspace?`,
        () => {
            if (removeTab(tabId)) showToast('Goal tab closed');
        }
    );
}

export function createGoal(args: CreateGoalArgs, folderId?: string): CreateGoalResult {
    if (!canEdit.value) throw new Error(t('access.look'));
    const tplKey = TEMPLATE_TREES[String(args.template)] ? String(args.template) : 'blank';
    const freshTree = cloneWithFreshIds(TEMPLATE_TREES[tplKey]);
    if (args.title && String(args.title).trim()) {
        freshTree.title = String(args.title).trim();
    }
    freshTree.deadline = normalizeDeadline(args.deadline);
    const newTab = createTabObject(freshTree, false);
    setFolder(newTab, folderId);
    state.workspace.tabs.push(newTab);
    hideOverview();
    state.workspace.activeTabId = newTab.id;
    saveWorkspace();
    centerTree(true);
    return {
        tabId: newTab.id,
        rootId: freshTree.id,
        title: freshTree.title,
        deadline: freshTree.deadline
    };
}

export function createGoalFromTemplate(templateKey: string, deadlineInput: string): void {
    if (!mayChange()) return;
    const deadline = deadlineInput ? normalizeDeadline(deadlineInput) : null;
    createGoal({ template: templateKey || 'blank', deadline }, folderInView());
    closeDialog();
    showToast('New goal tab created');
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

function setFolder(tab: AppTab, folderId: string | undefined): void {
    if (folderId) tab.folderId = folderId;
    else delete tab.folderId;
}

const folderById = (id: string): Folder | undefined => state.workspace.folders?.find(folder => folder.id === id);
const folderName = (name: string): string => singleLine(name).trim().slice(0, MAX_FOLDER_NAME);

// FolderDialog.vue asks for the name: of a new folder (`tabId`: with this goal in it), or of the folder `id`.
export function askFolder(what: NonNullable<UiState['folderDialog']>): void {
    if (mayChange()) state.ui.folderDialog = what;
}

export function createFolder(name: string, tabId?: string): string | null {
    const text = folderName(name);
    if (!text || !state.workspace.folders || !mayChange()) return null;
    const folder = { id: `folder_${generateId()}`, name: text };
    state.workspace.folders.push(folder);
    const tab = state.workspace.tabs.find(({ id }) => id === tabId);
    if (tab) setFolder(tab, folder.id);
    saveWorkspace();
    return folder.id;
}

export function renameFolder(id: string, name: string): void {
    const folder = folderById(id);
    const text = folderName(name);
    if (!folder || !text || text === folder.name || !mayChange()) return;
    folder.name = text;
    saveWorkspace();
}

function moveFolder(id: string, toIndex: number): boolean {
    const folders = state.workspace.folders ?? [];
    const from = folders.findIndex(folder => folder.id === id);
    const to = Math.max(0, Math.min(toIndex, folders.length - 1));
    if (from < 0 || from === to || !mayChange()) return false;
    folders.splice(to, 0, ...folders.splice(from, 1));
    saveWorkspace();
    return true;
}
export const moveFolderBy = (id: string, delta: number): boolean =>
    moveFolder(id, (state.workspace.folders ?? []).findIndex(folder => folder.id === id) + delta);

export function dropFolder(draggedId: string, targetId: string, after: boolean): void {
    const ids = (state.workspace.folders ?? []).map(({ id }) => id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId) + (after ? 1 : 0);
    moveFolder(draggedId, from < to ? to - 1 : to);
}

export function putInFolder(tabId: string, folderId: string | null): boolean {
    const tab = state.workspace.tabs.find(({ id }) => id === tabId);
    const folder = folderId ? folderById(folderId) : undefined;
    if (!tab || (folderId && !folder) || tab.folderId === folder?.id || !mayChange()) return false;
    setFolder(tab, folder?.id);
    saveWorkspace();
    showToast(folder ? t('folder.put', { name: folder.name }) : t('folder.out'));
    return true;
}

export function removeFolder(id: string): void {
    const folder = folderById(id);
    if (!folder || !isOwner.value || !mayChange()) return;
    const count = state.workspace.tabs.filter(tab => tab.folderId === id).length;
    requestConfirm(t('folder.deleteTitle', { name: folder.name }), count ? t('folder.deleteBody', { count }) : t('folder.deleteEmpty'), () => {
        if (!folderById(id) || !isOwner.value || !mayChange()) return;
        deleteFolder(state.workspace, id);
        if (!state.workspace.tabs.some(tab => tab.id === state.workspace.activeTabId)) state.workspace.activeTabId = state.workspace.tabs[0]?.id;
        saveWorkspace();
        ensureViewInitialized();
        showToast(t('folder.deleted'));
    }, t('folder.delete'));
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export function showOverview(folderId: string | null = null): void {
    state.ui.editingTabId = null;
    state.ui.overview = { open: true, folderId };
    try { sessionStorage.setItem(OVERVIEW_KEY, JSON.stringify({ folderId })); } catch { /* It closes with a reload then. */ }
}

export function hideOverview(): void {
    if (!state.ui.overview.open) return;
    state.ui.editingTabId = null;
    state.ui.overview = { open: false, folderId: null };
    try { sessionStorage.removeItem(OVERVIEW_KEY); } catch { /* Nothing was stored. */ }
}

// A new goal goes where the person is: in the folder that the overview shows, or next to the open goal.
function folderInView(): string | undefined {
    const { open, folderId } = state.ui.overview;
    const id = open ? folderId : activeTab.value.folderId;
    return id ? folderById(id)?.id : undefined;
}

// ---------------------------------------------------------------------------
// Deadline dialog
// ---------------------------------------------------------------------------

export function openDeadlineDialog(): void {
    if (!hasGoal.value || !mayChange()) return;
    state.ui.deadlineTabId = getActiveTab().id;
    state.ui.dialog = 'deadline';
}

function deadlineTab(): AppTab | undefined {
    return state.workspace.tabs.find(tab => tab.id === state.ui.deadlineTabId) || undefined;
}

export function saveDeadline(inputValue: string): void {
    const tab = deadlineTab();
    const normalized = normalizeDeadline(inputValue);
    if (!mayChange()) return;
    if (tab) {
        tab.tree.deadline = normalized;
        saveWorkspace();
    }
    closeDialog();
    showToast(normalized ? 'Goal deadline saved' : 'Goal deadline cleared');
}

export function clearDeadline(): void {
    const tab = deadlineTab();
    if (!mayChange()) return;
    if (tab) {
        tab.tree.deadline = null;
        saveWorkspace();
    }
    closeDialog();
    showToast('Goal deadline cleared');
}

// ---------------------------------------------------------------------------
// Task cards
// ---------------------------------------------------------------------------

export function openNodeDetails(nodeId: string): void {
    if (!state.ui.openDetailIds.includes(nodeId)) state.ui.openDetailIds.push(nodeId);
}

export function closeNodeDetails(nodeId: string): void {
    state.ui.openDetailIds = state.ui.openDetailIds.filter(id => id !== nodeId);
}

export function toggleNodeDetails(nodeId: string): void {
    if (isDetailsOpen(nodeId)) closeNodeDetails(nodeId);
    else openNodeDetails(nodeId);
}

export function closeAllNodeDetails(): void {
    if (state.ui.openDetailIds.length) state.ui.openDetailIds = [];
}

// Who should do a task; null for nobody.
export function assignNode(nodeId: string, assignee: string | null): void {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    if (!node) return;
    if (assignee) node.assignee = assignee;
    else delete node.assignee;
    saveWorkspace();
}

// Rules that agents must follow on a task and on everything under it. Text typed here is the user's own.
export function editRules(nodeId: string, change: (node: AppNode) => void): void {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    if (!node) return;
    try { change(node); }
    catch (error) { showToast((error as Error).message); return; }
    saveWorkspace();
}

// `by` is noted as the one who did it, unless the task already says who worked on it or was waiting
// for approval: ticking off an agent's work is not doing it.
export function toggleNodeCompletion(nodeId: string, by: string | null = null): void {
    if (!mayChange()) return;
    const found = findNode(nodeId);
    if (!found) return;
    const nextDone = found.node._state !== 'complete';
    const approved = found.node._state === 'review';
    markSubtree(found.node, nextDone);
    if (nextDone && by && !approved && !found.node.workers?.length) recordWorker(found.node, by, new Date().toISOString(), true);
    saveWorkspace();
}

// Finished, waiting for approval. Only in a goal whose review step is on.
export function sendToReview(nodeId: string): void {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    const goal = findTabOf(nodeId);
    if (!node || !goal || !usesReview(goal.tree)) return;
    setTaskState(goal.tree, node, 'review');
    saveWorkspace();
}

// Back to Open, with its assignee, notes and checkboxes. The agent chat that finished it opens again.
export async function sendBack(nodeId: string): Promise<void> {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    const goal = findTabOf(nodeId);
    if (!node || !goal || !usesReview(goal.tree)) return;
    setTaskState(goal.tree, node, 'open');
    saveWorkspace();
    let reopened: boolean | null = null;
    try {
        // The server checks the saved goal, so save it first.
        await flushGoalChanges();
        const response = await apiFetch('/api/chats', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ goalId: goal.id, sendBack: nodeId }), signal: AbortSignal.timeout(8000),
        });
        if (response.ok) reopened = Boolean(((await response.json()) as { reopened?: boolean }).reopened);
    } catch { /* Goaal is not reachable: the task is still sent back. */ }
    showToast(reopened === null ? 'Sent back, but its agent chat could not be reopened' : reopened ? 'Sent back; its agent chat is open again' : 'Sent back');
}

// Turns the review step of the active goal on or off, asking first when tasks are waiting in it.
export function toggleReviewStep(): void {
    if (!mayChange()) return;
    const { id, tree } = activeTab.value;
    const change = (on: boolean): void => {
        const goal = state.workspace.tabs.find(tab => tab.id === id);
        if (!goal || !mayChange()) return;
        setReviewStep(goal.tree, on);
        saveWorkspace();
    };
    if (!usesReview(tree)) return change(true);
    const waiting = [...taskStates(tree).values()].filter(item => item === 'review').length;
    if (!waiting) return change(false);
    const [tasks, they] = waiting === 1 ? ['1 task is', 'It becomes'] : [`${waiting} tasks are`, 'They become'];
    requestConfirm('Turn off Review', `${tasks} in Review. ${they} done if all checkboxes and subtasks are done, otherwise open.`, () => change(false), 'Turn off');
}

export function addChildTask(parentId: string): string | null {
    if (!mayChange()) return null;
    const found = findNode(parentId);
    if (!found) return null;
    found.node.collapsed = false;
    const newChild: AppNode = {
        id: generateId(),
        title: 'New Action Item',
        completed: false,
        collapsed: false,
        children: []
    };
    if (!found.node.children) found.node.children = [];
    found.node.children.push(newChild);
    openNodeDetails(newChild.id);
    saveWorkspace();
    return newChild.id;
}

export function deleteNode(nodeId: string): void {
    if (!mayChange()) return;
    const found = findNode(nodeId);
    if (!found || !found.parent) return;
    const parent = found.parent;
    const descCount = countDescendants(found.node);
    const performDelete = () => {
        if (!mayChange()) return;
        parent.children = (parent.children || []).filter((c) => c.id !== nodeId);
        saveWorkspace();
        showToast('Task removed');
    };
    if (descCount > 0) {
        requestConfirm(
            'Delete Branch',
            `Delete "${found.node.title}" and ${descCount} nested sub-task${descCount > 1 ? 's' : ''}?`,
            performDelete
        );
    } else {
        performDelete();
    }
}

export function toggleCollapsed(nodeId: string): void {
    const found = findNode(nodeId);
    if (!found) return;
    setCollapsed(found.node, !found.node.collapsed);
    saveWorkspace();
}

export function copyShortId(nodeId: string): void {
    const shortId = findNode(nodeId)?.node.shortId || '';
    void copyText(shortId, `${shortId} copied`);
}

const HIGHLIGHT_MS = 1800;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

// Shows a task wherever it is: opens its goal, expands the collapsed tasks above it, pans the map
// so it sits in the middle, and highlights its card for a moment. Returns false if it does not exist.
export function revealNode(nodeId: string): boolean {
    const tab = findTabOf(nodeId);
    if (!tab) return false;
    const above: AppNode[] = [];
    const walk = (node: AppNode): boolean => {
        if (node.id === nodeId) return true;
        above.push(node);
        if ((node.children || []).some(walk)) return true;
        above.pop();
        return false;
    };
    walk(tab.tree);
    const hidden = above.filter(node => node.collapsed);
    for (const node of hidden) setCollapsed(node, false);
    hideOverview();
    if (state.workspace.activeTabId !== tab.id) activateTab(tab.id);
    else if (hidden.length) saveWorkspace();
    const placed = layoutTree(tab.tree).nodes.find(item => item.node.id === nodeId);
    if (placed) {
        const vp = tab.viewport;
        // Small cards are hard to spot, so zoom in a little if needed.
        vp.scale = Math.max(vp.scale, 0.75);
        const { width, height } = state.ui.viewportSize;
        vp.x = Math.round(width / 2 - (placed.x + NODE_WIDTH / 2) * vp.scale);
        vp.y = Math.round(TOP_OFFSET + Math.max(0, height - TOP_OFFSET) / 2 - (placed.y + NODE_HEIGHT / 2) * vp.scale);
        vp.initialized = true;
        keepView();
    }
    state.ui.highlightNodeId = nodeId;
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => { state.ui.highlightNodeId = null; }, HIGHLIGHT_MS);
    return true;
}

export function copyNodeDetails(nodeId: string): void {
    const tab = findTabOf(nodeId) || getActiveTab();
    void copyText(describeNode(tab, nodeId), 'Task details copied');
}

export function requestAttach(nodeId: string): void {
    openNodeDetails(nodeId);
    state.ui.attachRequestNodeId = nodeId;
}

export function clearAttachRequest(): void {
    state.ui.attachRequestNodeId = null;
}

// ---------------------------------------------------------------------------
// Task editor: title and notes
// ---------------------------------------------------------------------------

export function setNodeTitle(nodeId: string, value: string): string {
    const shown = singleLine(value);
    const title = shown.trim();
    const node = findNode(nodeId)?.node;
    if (!title || !node || !mayChange()) return shown;
    node.title = title;
    saveWorkspace(`${nodeId} title`);
    return shown;
}

export function setNotes(nodeId: string, value: string): void {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    if (!node) return;
    // The goal file would be refused.
    if (value.length > MAX_NOTES_LENGTH) {
        showToast(`Not saved: notes are limited to ${MAX_NOTES_LENGTH.toLocaleString('en')} characters`);
        return;
    }
    if (value.trim()) node.notes = value;
    else delete node.notes;
    saveWorkspace(`${nodeId} notes`);
}

export function setNoteCheck(nodeId: string, item: number, done: boolean): void {
    if (!mayChange()) return;
    const node = findNode(nodeId)?.node;
    if (!node?.notes) return;
    node.notes = setCheck(node.notes, item, done);
    saveWorkspace();
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

// Replaces a node's attachments. Throws (with a user-facing message) when invalid or when the
// goal would be too big.
export function commitAttachments(nodeId: string, attachments: Attachment[]): void {
    const current = findNode(nodeId)?.node;
    if (!current) throw new Error('This task or goal no longer exists.');
    if (!canEdit.value) throw new Error(t('access.look'));
    if (!validAttachments(attachments.filter(attachmentLoaded))) throw new Error('Invalid attachments.');
    const before = current.attachments;
    current.attachments = attachments;
    const goal = sharedWorkspace(state.workspace).tabs.find(tab => findNodeAndParent(tab.tree, nodeId));
    if (goal && new TextEncoder().encode(JSON.stringify(goal)).length > MAX_GOAL_BYTES - 1024) {
        if (before === undefined) delete current.attachments; else current.attachments = before;
        throw new Error(`This goal is full (${MAX_GOAL_BYTES / 1024 / 1024} MB). Remove an attachment before adding more.`);
    }
    saveWorkspace();
}

export async function attachFiles(nodeId: string, files: File[]): Promise<void> {
    if (!mayChange()) return;
    if (!files.length) return;
    state.ui.attachingNodeIds.push(nodeId);
    try {
        if (files.length + (findNode(nodeId)?.node.attachments?.length || 0) > MAX_ATTACHMENTS) throw new Error(`Up to ${MAX_ATTACHMENTS} attachments per task or goal.`);
        const attachments = await Promise.all(files.map(file => readAttachment(file)));
        const current = findNode(nodeId)?.node;
        if (!current) throw new Error('This task or goal no longer exists.');
        if ((current.attachments?.length || 0) + attachments.length > MAX_ATTACHMENTS) throw new Error(`Up to ${MAX_ATTACHMENTS} attachments per task or goal.`);
        commitAttachments(nodeId, [...(current.attachments || []), ...attachments]);
        showToast(`${files.length === 1 ? 'File' : 'Files'} attached`);
    } catch (error) {
        showToast((error as Error).message);
    } finally {
        const index = state.ui.attachingNodeIds.indexOf(nodeId);
        if (index >= 0) state.ui.attachingNodeIds.splice(index, 1);
    }
}

export function removeAttachment(nodeId: string, attachmentId: string): void {
    try {
        commitAttachments(nodeId, (findNode(nodeId)?.node.attachments || []).filter(item => item.id !== attachmentId));
    } catch (error) {
        showToast((error as Error).message);
    }
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------

export function saveJson(name: string, data: unknown): void {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
}

export async function exportWorkspaceFile(): Promise<void> {
    let payload;
    try {
        payload = { version: 2, exportedAt: new Date().toISOString(), workspace: await inlineImages(state.workspace) };
    } catch (error) {
        showToast((error as Error).message);
        return;
    }
    saveJson('goaal-workspace.json', payload);
    showToast('Workspace exported as JSON');
}

// Characters that a file name can't have on some computers become spaces.
export const fileName = (title: string): string =>
    Array.from(title.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').replace(/\s+/g, ' ')).slice(0, 80).join('').replace(/^[. ]+|[. ]+$/g, '') || 'goal';

// After a reload without the server, this page has the names of files but not their text.
function requireLoadedFiles(node: GoalNode): void {
    const file = node.attachments?.find(attachment => !attachmentLoaded(attachment));
    if (file) throw new Error(`${file.name} is not loaded. Reconnect, then export again.`);
    node.children?.forEach(requireLoadedFiles);
}

export async function exportGoalFile(): Promise<void> {
    if (!hasGoal.value) return;
    const { tabs: [goal] } = sharedWorkspace({ tabs: [getActiveTab()] });
    try {
        requireLoadedFiles(goal.tree);
        const { tabs: [{ tree }] } = await inlineImages({ tabs: [goal] });
        const file = goalFile(tree);
        saveJson(`${fileName(tree.title)}.json`, file);
        showToast(file.missingImages ? `Goal exported, but without missing files: ${file.missingImages.join(', ')}` : 'Goal exported as JSON');
    } catch (error) {
        showToast((error as Error).message);
    }
}

// What is in a file picked in a hidden file input (the UI clears the input's value afterwards).
async function openImport(file: File): Promise<OpenedFile> {
    if (file.size > MAX_WORKSPACE_BYTES) throw new Error('File is too large to import (32 MB maximum)');
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Windows PowerShell writes UTF-16 with `goaal export > file`.
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    let data: unknown;
    try {
        data = JSON.parse(new TextDecoder(encoding).decode(bytes));
    } catch {
        throw new Error('Invalid JSON file');
    }
    const opened = openGoalFile(data);
    if (!opened) throw new Error('Unrecognized JSON format');
    return opened;
}

const withoutImages = (missing: string[]): string => missing.length ? `, but without images that are not in the file: ${missing.join(', ')}` : '';

async function addImportedGoal(tree: unknown): Promise<void> {
    if (!canEdit.value) throw new Error(t('access.look'));
    validateTreeAttachments(tree);
    validateTreeTitles(tree);
    const missing = await storeImages([tree as GoalNode]);
    // The access can have changed while the images were sent.
    if (!canEdit.value) throw new Error(t('access.look'));
    const imported = createTabObject(cloneWithFreshIds(tree as CloneSource), false);
    setFolder(imported, folderInView());
    state.workspace.tabs.push(imported);
    hideOverview();
    relinkCopies(state.workspace, [tree], [imported.tree]);
    state.workspace.activeTabId = imported.id;
    saveWorkspace();
    centerTree(true);
    showToast(`Goal imported${withoutImages(missing)}`);
}

async function openWorkspaceBackup(workspace: AppWorkspace): Promise<void> {
    const missing = await storeImages(workspace.tabs.map(tab => tab.tree));
    replaceWorkspace(workspace);
    closeDialog();
    centerTree(true);
    showToast(`Workspace imported${withoutImages(missing)}`);
}

const orToast = (action: () => Promise<void>): void => {
    action().catch((error: Error) => showToast(error.message));
};

// Adds the goal in a file next to the others. A backup of the whole workspace belongs in Settings.
export async function importGoalFile(file: File): Promise<void> {
    if (!mayChange()) return;
    try {
        const opened = await openImport(file);
        if (opened.kind === 'goal') return await addImportedGoal(opened.tree);
        requestConfirm('This is a whole workspace', 'This file is a backup of a whole workspace, not one goal. To import it, choose Import workspace in Settings.', () => openDialog('settings'), 'Open Settings', false);
    } catch (error) {
        showToast((error as Error).message);
    }
}

const goalCount = (count: number): string => count === 1 ? '1 goal' : `${count} goals`;

// Replaces all goals with those in a backup, after asking.
export async function importWorkspaceFile(file: File): Promise<void> {
    if (!mayChange()) return;
    try {
        const opened = await openImport(file);
        if (opened.kind === 'goal') {
            requestConfirm('This is one goal', 'This file has one goal, not a whole workspace. Add it next to your other goals?', () => orToast(async () => { await addImportedGoal(opened.tree); closeDialog(); }), 'Add goal', false);
            return;
        }
        const workspace = opened.workspace as unknown as AppWorkspace;
        // Replacing deletes the goals that are here.
        if (!isOwner.value) throw new Error(t('access.ownerOnly'));
        if (workspace.folders !== undefined && !validFolders(workspace.folders)) throw new Error('Backup contains an invalid folder.');
        for (const tab of workspace.tabs) {
            validateTreeIds(tab);
            validateTreeAttachments(tab.tree);
            validateTreeTitles(tab.tree);
            markImportedRules(tab.tree);
            // A backup from the goaal command or an agent has none.
            tab.viewport ??= { x: 0, y: 0, scale: 1, initialized: false };
        }
        requestConfirm('Replace all your goals?', `This removes what you have now (${goalCount(state.workspace.tabs.length)}) and opens what is in the file (${goalCount(workspace.tabs.length)}).`, () => orToast(() => openWorkspaceBackup(workspace)), 'Replace all goals');
    } catch (error) {
        showToast((error as Error).message);
    }
}

// Exposed for the layout constants some components need.
export { NODE_WIDTH, NODE_HEIGHT };
