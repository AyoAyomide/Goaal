// Loading and saving the workspace: legacy localStorage migration, the per-device view
// state (camera positions and selected goal), and wiring of the file sync in
// src/workspace-sync.ts (server polling, offline cache, sharing changes with other open
// browser tabs through `storage` events). Storage keys and behaviour are unchanged from the
// legacy src/main.ts. The store (store.ts) owns the state; this module has no state of its own
// beyond the view state read once at start-up.
import { createWorkspaceSync, readSyncCache, SYNC_KEY } from '../workspace-sync.ts';
import { knownPlaces } from './access.ts';
import { inCloud, inDrafts, mayKeepCopy, person, storageKey } from '../local-api.ts';
import type { WorkspaceSync, WorkspaceSyncOptions } from '../workspace-sync.ts';
import { assignShortIds } from '../../../server/src/shared/short-ids.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../../../server/src/shared/templates.ts';
import { cloneWithFreshIds, createTabObject, normalizeDeadline } from './model.ts';
import type { AppNode, AppViewport, AppWorkspace } from './model.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';

// Older builds cached the whole workspace here; it is read once, then removed.
export const WORKSPACE_STORAGE_KEY = 'goal_organogram_workspace_v2';
// Per-device camera positions and selected goal. Goals themselves live in the sync cache.
export const VIEW_STORAGE_KEY = storageKey('goal_organogram_view_v1');
export const LEGACY_STORAGE_KEY = 'goal_organogram_data_v1';

// The old full-workspace cache, read once on start-up.
interface LegacyWorkspace {
    tabs?: {
        id?: string;
        tree?: AppNode;
        deadline?: string | null;
        viewport?: Partial<AppViewport>;
    }[];
    activeTabId?: string;
}

export interface StoredView {
    activeTabId?: string;
    viewports?: Record<string, AppViewport>;
}

// The workspace to start with: the old full cache, the even older single-tree cache, or the
// "webapp" template. (The sync cache, if any, is applied on top by the store.)
export function loadInitialWorkspace(): AppWorkspace {
    // What an older build left here belongs to this computer.
    if (!inCloud) try {
        const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
        if (raw) {
            const parsed: LegacyWorkspace | null = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
                const activeExists = parsed.tabs.some((t) => t.id === parsed.activeTabId);
                return {
                    tabs: parsed.tabs.map((t) => {
                        const tree = t.tree || cloneWithFreshIds(TEMPLATES.blank);
                        if (!tree.deadline && t.deadline) {
                            tree.deadline = normalizeDeadline(t.deadline);
                        } else {
                            tree.deadline = normalizeDeadline(tree.deadline);
                        }
                        return {
                            id: t.id || ('tab_' + Math.random().toString(36).slice(2, 7)),
                            tree,
                            viewport: {
                                x: Number(t.viewport?.x) || 0,
                                y: Number(t.viewport?.y) || 0,
                                scale: Number(t.viewport?.scale) || 1,
                                initialized: Boolean(t.viewport?.initialized)
                            }
                        };
                    }),
                    activeTabId: activeExists ? parsed.activeTabId : parsed.tabs[0].id
                };
            }
        }

        const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw) {
            const legacyTree: AppNode | null = JSON.parse(legacyRaw);
            if (legacyTree && legacyTree.title) {
                const tab = createTabObject(legacyTree, false);
                return { tabs: [tab], activeTabId: tab.id };
            }
        }
    } catch (err) {
        console.warn('Failed to load workspace from storage:', err);
    }

    // The sample goal is only for the first visit of someone, and that is in Drafts. This browser may have no copy of
    // goals that someone does have: see copies.ts.
    // Only workspaces have folders, and not the Drafts of someone else. When this browser does not know which one it is,
    // the list of places says so: see readPlaces.
    if (!inDrafts()) return { tabs: [], ...(knownPlaces().find(({ id }) => id === person?.workspace)?.kind === 'workspace' ? { folders: [] } : {}) };
    if (knownPlaces().length) return { tabs: [] };
    const firstTab = createTabObject(cloneWithFreshIds(TEMPLATES.webapp), false);
    firstTab.id = firstTab.id.replace('tab_', SAMPLE_TAB_PREFIX);
    return { tabs: [firstTab], activeTabId: firstTab.id };
}

// Whether this browser held goals from an older build (they migrate into the file once).
export const hasLocalWorkspace = !inCloud && Boolean(localStorage.getItem(WORKSPACE_STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY));

// The view state saved on this device, read once at start-up.
export const storedView: StoredView = (() => {
    try { return JSON.parse(localStorage.getItem(VIEW_STORAGE_KEY) ?? 'null') || {}; }
    catch { return {}; }
})();

export function saveViewState(workspace: AppWorkspace): void {
    if (!mayKeepCopy()) return;
    try {
        localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({
            activeTabId: workspace.activeTabId,
            viewports: Object.fromEntries(workspace.tabs.map(tab => [tab.id, tab.viewport])),
        }));
    } catch (err) {
        console.warn('Failed to save view state:', err);
    }
}

// Builds the local workspace from goals that arrived from the file, another tab, or the sync
// cache: keeps this device's camera per goal and its selected goal when it still exists.
export function mergeSharedWorkspace(current: AppWorkspace, incoming: Workspace): AppWorkspace {
    const shared: Workspace = JSON.parse(JSON.stringify(incoming));
    assignShortIds(shared);
    const existing = new Map(current.tabs.map(tab => [tab.id, tab]));
    return {
        tabs: shared.tabs.map(tab => ({
            ...tab,
            viewport: existing.get(tab.id)?.viewport || storedView.viewports?.[tab.id] || { x: 0, y: 0, scale: 1, initialized: false },
        })),
        ...(shared.folders ? { folders: shared.folders } : {}),
        activeTabId: [current.activeTabId, storedView.activeTabId].find(id => shared.tabs.some(tab => tab.id === id)) || shared.tabs[0]?.id,
    };
}

// The goals cached by the file sync on a previous visit, if any.
export function cachedWorkspace(): Workspace | null {
    const syncCache = readSyncCache();
    // No goals is something else than no copy: someone deleted them all.
    return Array.isArray(syncCache?.local?.tabs) ? syncCache.local : null;
}

export type SyncWiring = Omit<WorkspaceSyncOptions, 'hasLocalData' | 'key' | 'ask'>;

// Creates and starts the file sync; resolves after the first sync attempt. `created` gets it before the first question.
export async function startWorkspaceSync(wiring: SyncWiring, created: (sync: WorkspaceSync) => void): Promise<void> {
    const workspaceSync = createWorkspaceSync({ ...wiring, hasLocalData: hasLocalWorkspace });
    created(workspaceSync);
    await workspaceSync.start();
    // The sync cache now holds the goals, so the old full copy only wastes quota.
    if (!inCloud && localStorage.getItem(SYNC_KEY) !== null) localStorage.removeItem(WORKSPACE_STORAGE_KEY);
}
