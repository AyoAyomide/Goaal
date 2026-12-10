import { TEMPLATES } from './templates.js';
import './styles.css';
import { createWorkspaceSync, readSyncCache, sharedWorkspace, SYNC_KEY } from './workspace-sync.js';
import { assignShortIds, resolveIdArgs } from './short-ids.js';
import { checklistStats, combinedProgress, editNotes, formatNotes, MAX_NOTES_LENGTH, parseNotes, setAllChecks } from './task-notes.js';
import { attachmentLoaded, cloneAttachments, validAttachments, validateTreeAttachments, MAX_WORKSPACE_BYTES } from './attachments.js';
import { bindAttachments, inlineImages } from './attachment-ui.js';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import { createIcons, Activity, BookOpen, CalendarClock, Check, Copy, Cpu, List, ListChecks, Download, Ellipsis, FilePlus2, Maximize2, Network, Paperclip, Plus, PlusCircle, Rocket, Smartphone, Sparkles, Terminal, Trash2, Upload, X, ZoomIn, ZoomOut } from 'lucide';

const lucide = { createIcons: () => createIcons({ icons: { Activity, BookOpen, CalendarClock, Check, Copy, Cpu, List, ListChecks, Download, Ellipsis, FilePlus2, Maximize2, Network, Paperclip, Plus, PlusCircle, Rocket, Smartphone, Sparkles, Terminal, Trash2, Upload, X, ZoomIn, ZoomOut } }) };

/**
 * ============================================================================
 * GOAL ORGANOGRAM APPLICATION (MULTI-GOAL WORKSPACE EDITION)
 * Architecture:
 * 1. Multi-Goal Workspace State: Array of goal tabs, each containing its own
 *    hierarchical task tree and isolated viewport camera state (x, y, scale).
 * 2. Layout Engine: Recursive subtree width calculation for overlap-free 2D trees.
 * 3. Rendering Engine: Renders tab strip with SVG circular progress rings,
 *    HTML organogram cards, and smooth cubic-bezier SVG connectors.
 * 4. Viewport Controller: Per-tab pan & zoom persistence + auto-fit.
 * ============================================================================
 */

// Older builds cached the whole workspace here; it is read once, then removed.
const WORKSPACE_STORAGE_KEY = 'goal_organogram_workspace_v2';
// Per-device camera positions and selected goal. Goals themselves live in the sync cache.
const VIEW_STORAGE_KEY = 'goal_organogram_view_v1';
const LEGACY_STORAGE_KEY = 'goal_organogram_data_v1';

// Layout Constants (in logical pixels)
const NODE_WIDTH = 240;
const NODE_HEIGHT = 184;
const SIBLING_GAP = 36;
const LEVEL_GAP = 84;
const TOP_OFFSET = 144; // Accounts for floating header + multi-goal tab bar

// Pointer interaction state
const pointerState = {
    isDragging: false,
    startX: 0,
    startY: 0
};

// Inline edit state
let editingNodeId = null;
const openDetailIds = new Set(); // tasks whose full-text dropdowns are open, oldest first
let editingTabId = null;

// PWA Install Prompt State
let deferredInstallPrompt = null;

// ============================================================================
// CORE STATE, TEMPLATES, PROGRESS & LAYOUT ENGINE
// ============================================================================

let viewportEl = null;
let worldEl = null;
let svgEl = null;
let nodesLayerEl = null;
let tabsContainerEl = null;
let zoomLabelEl = null;
let headerStatsEl = null;

let toastTimer = null;

function generateId() {
    return 'node_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function showToast(message) {
    const toastEl = document.getElementById('toast');
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.remove('opacity-0', 'translate-y-2', 'pointer-events-none');
    toastEl.classList.add('opacity-100', 'translate-y-0');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toastEl.classList.add('opacity-0', 'translate-y-2', 'pointer-events-none');
        toastEl.classList.remove('opacity-100', 'translate-y-0');
    }, 2200);
}

async function copyText(text, label = 'Copied') {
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

function describeNode(tab, nodeId) {
    const found = findNodeAndParent(tab.tree, nodeId);
    if (!found) return '';
    const { node, parent } = found;
    const pct = node._progress ?? 0;
    const children = node.children || [];
    const lines = [
        `Task: ${node.title}`,
        `ID: ${node.shortId}`,
        `Status: ${pct === 100 ? 'Done' : 'Open'} (${pct}%)`,
        `Goal: ${tab.tree.title} (${tab.tree.shortId})`,
    ];
    if (parent) lines.push(`Parent: ${parent.title} (${parent.shortId})`);
    const items = parseNotes(node.notes);
    if (items.length) {
        lines.push('Notes:');
        for (const item of formatNotes(items).split('\n')) lines.push(`  ${item}`);
    }
    if (children.length) {
        lines.push(`Sub-tasks (${children.length}):`);
        for (const child of children) {
            lines.push(`  - [${(child._progress ?? 0) === 100 ? 'x' : ' '}] ${child.title} (${child.shortId})`);
        }
    }
    return lines.join('\n');
}

function bindClick(id, handler) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handler);
}


function cloneWithFreshIds(node) {
    return {
        id: generateId(),
        title: node.title,
        ...(node.notes ? { notes: String(node.notes).slice(0, MAX_NOTES_LENGTH) } : {}),
        ...(node.attachments !== undefined ? { attachments: cloneAttachments(node.attachments) } : {}),
        completed: Boolean(node.completed),
        collapsed: Boolean(node.collapsed),
        deadline: node.deadline || null,
        children: (node.children || []).map(cloneWithFreshIds)
    };
}

function normalizeDeadline(value) {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString();
}

function formatCountdown(deadlineIso, nowMs = Date.now()) {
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

    let badgeClass = 'bg-indigo-50 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800';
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

function toDatetimeLocalValue(isoString) {
    const iso = normalizeDeadline(isoString);
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function createTabObject(tree, setInitialized = false) {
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

function loadInitialWorkspace() {
    try {
        const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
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
            const legacyTree = JSON.parse(legacyRaw);
            if (legacyTree && legacyTree.title) {
                const tab = createTabObject(legacyTree, false);
                return { tabs: [tab], activeTabId: tab.id };
            }
        }
    } catch (err) {
        console.warn('Failed to load workspace from storage:', err);
    }

    const firstTab = createTabObject(cloneWithFreshIds(TEMPLATES.webapp), false);
    return { tabs: [firstTab], activeTabId: firstTab.id };
}

let workspace = loadInitialWorkspace();
assignShortIds(workspace);
let workspaceSync;
const hasLocalWorkspace = Boolean(localStorage.getItem(WORKSPACE_STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY));
const storedView = (() => {
    try { return JSON.parse(localStorage.getItem(VIEW_STORAGE_KEY)) || {}; }
    catch { return {}; }
})();

function saveViewState() {
    try {
        localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({
            activeTabId: workspace.activeTabId,
            viewports: Object.fromEntries(workspace.tabs.map(tab => [tab.id, tab.viewport])),
        }));
    } catch (err) {
        console.warn('Failed to save view state:', err);
    }
}

function applySharedWorkspace(incoming) {
    const shared = JSON.parse(JSON.stringify(incoming));
    assignShortIds(shared);
    const existing = new Map(workspace.tabs.map(tab => [tab.id, tab]));
    workspace = {
        tabs: shared.tabs.map(tab => ({
            ...tab,
            viewport: existing.get(tab.id)?.viewport || storedView.viewports?.[tab.id] || { x: 0, y: 0, scale: 1, initialized: false },
        })),
        activeTabId: [workspace.activeTabId, storedView.activeTabId].find(id => shared.tabs.some(tab => tab.id === id)) || shared.tabs[0].id,
    };
    saveViewState();
    if (viewportEl) {
        renderWorkspace();
        applyTransform();
    }
}

const syncCache = readSyncCache();
if (syncCache?.local?.tabs?.length) applySharedWorkspace(syncCache.local);

function saveWorkspace() {
    assignShortIds(workspace);
    saveViewState();
    workspaceSync?.changed();
}

function getActiveTab() {
    const found = workspace.tabs.find((t) => t.id === workspace.activeTabId);
    if (found) return found;
    workspace.activeTabId = workspace.tabs[0].id;
    return workspace.tabs[0];
}

function computeProgress(node) {
    const children = node.children || [];
    let completedLeaves = 0;
    let totalLeaves = 0;
    const childProgresses = children.map((child) => {
        const childStats = computeProgress(child);
        completedLeaves += childStats.completedLeaves;
        totalLeaves += childStats.totalLeaves;
        return childStats.progress;
    });

    // Sub-tasks and ticked checkboxes both count; a task with neither uses its own flag.
    const combined = combinedProgress(node, childProgresses);
    const progress = combined ?? (node.completed ? 100 : 0);
    node._progress = progress;
    if (combined !== null) node.completed = progress === 100;
    if (!children.length) {
        completedLeaves = progress === 100 ? 1 : 0;
        totalLeaves = 1;
    }
    node._completedLeaves = completedLeaves;
    node._totalLeaves = totalLeaves;
    return { progress, completedLeaves, totalLeaves };
}

function findNodeAndParent(root, targetId, parent = null) {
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

function setSubtreeCompletion(node, completed) {
    node.completed = completed;
    if (node.notes) node.notes = setAllChecks(node.notes, completed);
    node._progress = completed ? 100 : 0;
    for (const child of node.children || []) {
        setSubtreeCompletion(child, completed);
    }
}

function countDescendants(node) {
    let count = 0;
    for (const child of node.children || []) {
        count += 1 + countDescendants(child);
    }
    return count;
}

function measureSubtree(node) {
    const children = (!node.collapsed && Array.isArray(node.children)) ? node.children : [];
    if (children.length === 0) {
        node._subtreeWidth = NODE_WIDTH;
        return NODE_WIDTH;
    }
    let total = 0;
    children.forEach((child, idx) => {
        total += measureSubtree(child);
        if (idx > 0) total += SIBLING_GAP;
    });
    node._subtreeWidth = Math.max(NODE_WIDTH, total);
    return node._subtreeWidth;
}

function layoutSubtree(node, leftX, topY, depth = 0, positioned = []) {
    measureSubtree(node);
    const x = leftX + (node._subtreeWidth - NODE_WIDTH) / 2;
    const y = topY;
    const entry = { node, x, y, depth };
    positioned.push(entry);

    const children = (!node.collapsed && Array.isArray(node.children)) ? node.children : [];
    if (children.length > 0) {
        let childrenSpan = 0;
        children.forEach((child, idx) => {
            childrenSpan += child._subtreeWidth || NODE_WIDTH;
            if (idx > 0) childrenSpan += SIBLING_GAP;
        });

        let cursorX = (x + NODE_WIDTH / 2) - (childrenSpan / 2);
        const childTopY = y + NODE_HEIGHT + LEVEL_GAP;

        for (const child of children) {
            const cw = child._subtreeWidth || NODE_WIDTH;
            layoutSubtree(child, cursorX, childTopY, depth + 1, positioned);
            cursorX += cw + SIBLING_GAP;
        }
    }

    return positioned;
}

function getDepthTheme(depth) {
    if (depth === 0) {
        return {
            badge: 'bg-indigo-600 text-white',
            label: 'MAIN GOAL',
            border: 'border-indigo-300 dark:border-indigo-500 ring-2 ring-indigo-500/15',
            bar: 'bg-indigo-600'
        };
    }
    if (depth === 1) {
        return {
            badge: 'bg-sky-100 text-sky-800',
            label: 'MILESTONE',
            border: 'border-sky-200',
            bar: 'bg-sky-500'
        };
    }
    return {
        badge: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200',
        label: 'TASK',
        border: 'border-slate-200 dark:border-slate-700',
        bar: 'bg-emerald-500'
    };
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ============================================================================
// RENDERING ENGINE (TABS, ORGANOGRAM CARDS & SVG CONNECTORS)
// ============================================================================

function updateDeadlineCountdowns() {
    const activeTab = getActiveTab();
    if (nodesLayerEl && activeTab?.tree) {
        const rootCdEl = nodesLayerEl.querySelector(`[data-node-countdown="${activeTab.tree.id}"]`);
        if (rootCdEl) {
            const cd = formatCountdown(activeTab.tree.deadline);
            if (cd) {
                rootCdEl.textContent = cd.label;
                rootCdEl.className = `text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md border ${cd.badgeClass}`;
                rootCdEl.classList.remove('hidden');
            } else {
                rootCdEl.textContent = '';
                rootCdEl.classList.add('hidden');
            }
        }
    }
}

function moveTab(tabId, toIndex) {
    const fromIndex = workspace.tabs.findIndex(tab => tab.id === tabId);
    if (fromIndex < 0) return false;
    const target = Math.max(0, Math.min(toIndex, workspace.tabs.length - 1));
    if (target === fromIndex) return false;
    const [tab] = workspace.tabs.splice(fromIndex, 1);
    workspace.tabs.splice(target, 0, tab);
    saveWorkspace();
    renderTabs();
    return true;
}

let draggedTabId = null;

function clearTabDropMarkers() {
    tabsContainerEl?.querySelectorAll('.drop-before, .drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
}

function renderTabs() {
    if (!tabsContainerEl) return;
    const canClose = workspace.tabs.length > 1;

    tabsContainerEl.innerHTML = workspace.tabs.map((tab) => {
        const isActive = tab.id === workspace.activeTabId;
        const title = escapeHtml(tab.tree.title);
        const titleContent = editingTabId === tab.id
            ? `<input type="text" data-tab-rename="${tab.id}" aria-label="Goal name" value="${title}" class="goal-tab-rename">`
            : `<button type="button" role="tab" data-select-tab="${tab.id}" aria-selected="${isActive}" tabindex="${isActive ? 0 : -1}" class="goal-tab-title" title="${title} (Double-click to rename, drag or Alt+Shift+Arrow to move)">${title}</button>`;

        return `
            <div data-tab-id="${tab.id}" role="presentation" draggable="${editingTabId !== tab.id}" class="goal-tab${isActive ? ' is-active' : ''}">
                ${titleContent}
                ${canClose ? `
                    <button type="button" data-close-tab="${tab.id}" class="goal-tab-close" aria-label="Close ${title}" title="Close goal tab">
                        <i data-lucide="x" class="w-3.5 h-3.5" aria-hidden="true"></i>
                    </button>
                ` : ''}
            </div>
        `;
    }).join('');

    tabsContainerEl.querySelectorAll('[data-tab-id]').forEach((tabEl) => {
        const tabId = tabEl.getAttribute('data-tab-id');
        tabEl.addEventListener('click', (e) => {
            if (e.target.closest('[data-close-tab]') || e.target.closest('[data-tab-rename]')) return;
            if (workspace.activeTabId !== tabId) {
                workspace.activeTabId = tabId;
                editingNodeId = null;
                editingTabId = null;
                saveWorkspace();
                renderWorkspace();
                const nextTab = getActiveTab();
                if (!nextTab.viewport.initialized) {
                    centerTree(true);
                } else {
                    applyTransform();
                }
            }
        });

        tabEl.addEventListener('dragstart', (e) => {
            if (editingTabId === tabId) return e.preventDefault();
            draggedTabId = tabId;
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', tabId);
            tabEl.classList.add('is-dragging');
        });

        tabEl.addEventListener('dragend', () => {
            draggedTabId = null;
            tabEl.classList.remove('is-dragging');
            clearTabDropMarkers();
        });

        tabEl.addEventListener('dragover', (e) => {
            if (!draggedTabId || draggedTabId === tabId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const rect = tabEl.getBoundingClientRect();
            const after = e.clientX > rect.left + rect.width / 2;
            clearTabDropMarkers();
            tabEl.classList.add(after ? 'drop-after' : 'drop-before');
        });

        tabEl.addEventListener('dragleave', (e) => {
            if (!tabEl.contains(e.relatedTarget)) tabEl.classList.remove('drop-before', 'drop-after');
        });

        tabEl.addEventListener('drop', (e) => {
            if (!draggedTabId || draggedTabId === tabId) return;
            e.preventDefault();
            const after = tabEl.classList.contains('drop-after');
            const fromIndex = workspace.tabs.findIndex(tab => tab.id === draggedTabId);
            let toIndex = workspace.tabs.findIndex(tab => tab.id === tabId) + (after ? 1 : 0);
            if (fromIndex < toIndex) toIndex -= 1;
            const movedId = draggedTabId;
            draggedTabId = null;
            clearTabDropMarkers();
            if (moveTab(movedId, toIndex)) showToast('Goal tab moved');
        });

        tabEl.addEventListener('keydown', (e) => {
            if (!e.target.matches('[data-select-tab]')) return;
            const index = workspace.tabs.findIndex(tab => tab.id === tabId);
            if (e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                if (moveTab(tabId, index + (e.key === 'ArrowRight' ? 1 : -1))) {
                    tabsContainerEl.querySelector(`[data-select-tab="${tabId}"]`)?.focus();
                }
                return;
            }
            let nextIndex;
            if (e.key === 'ArrowRight') nextIndex = (index + 1) % workspace.tabs.length;
            else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + workspace.tabs.length) % workspace.tabs.length;
            else if (e.key === 'Home') nextIndex = 0;
            else if (e.key === 'End') nextIndex = workspace.tabs.length - 1;
            else return;
            e.preventDefault();
            const nextId = workspace.tabs[nextIndex].id;
            tabsContainerEl.querySelector(`[data-select-tab="${nextId}"]`).click();
            tabsContainerEl.querySelector(`[data-select-tab="${nextId}"]`).focus();
        });

        tabEl.addEventListener('dblclick', (e) => {
            if (e.target.closest('[data-close-tab]')) return;
            editingTabId = tabId;
            renderTabs();
            const input = tabsContainerEl.querySelector(`[data-tab-rename="${tabId}"]`);
            if (input) {
                input.focus();
                input.select();
            }
        });
    });

    tabsContainerEl.querySelectorAll('[data-tab-rename]').forEach((input) => {
        const tabId = input.getAttribute('data-tab-rename');
        const commitRename = () => {
            const tab = workspace.tabs.find((t) => t.id === tabId);
            if (tab) {
                const val = input.value.trim();
                if (val) tab.tree.title = val;
            }
            editingTabId = null;
            saveWorkspace();
            renderWorkspace();
        };
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitRename();
            } else if (e.key === 'Escape') {
                editingTabId = null;
                renderTabs();
            }
        });
        input.addEventListener('blur', commitRename);
    });

    tabsContainerEl.querySelectorAll('[data-close-tab]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const tabId = btn.getAttribute('data-close-tab');
            const tab = workspace.tabs.find((t) => t.id === tabId);
            if (!tab || workspace.tabs.length <= 1) return;

            openConfirmModal(
                'Close Goal Tab',
                `Remove "${tab.tree.title}" and all of its tasks from your workspace?`,
                () => {
                    workspace.tabs = workspace.tabs.filter((t) => t.id !== tabId);
                    if (workspace.activeTabId === tabId) {
                        workspace.activeTabId = workspace.tabs[0].id;
                    }
                    saveWorkspace();
                    renderWorkspace();
                    const cur = getActiveTab();
                    if (!cur.viewport.initialized) centerTree(true);
                    else applyTransform();
                    showToast('Goal tab closed');
                }
            );
        });
    });
}

function autosizeField(field) {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
}

// Put the caret in a field of a task's open editor (after a re-render replaced the DOM).
function focusTaskField(nodeId, selector, caret = 'end') {
    const field = nodesLayerEl?.querySelector(`[data-node-details="${nodeId}"] ${selector}`);
    if (!field) return;
    field.focus();
    if (caret === 'all') field.select();
    else {
        const position = caret === 'start' ? 0 : field.value.length;
        field.setSelectionRange(position, position);
    }
}

// The open dropdown is the task's editor: its title, plus a list of bullet sentences and
// checkboxes. Typing saves without re-rendering, so the caret stays put; structural changes
// (ticking, adding, removing) re-render because they change progress.
function bindTaskEditor(panel, node, isRoot) {
    const nodeId = node.id;
    const currentNode = () => workspace.tabs.map(tab => findNodeAndParent(tab.tree, nodeId)?.node).find(Boolean);
    bindAttachments(panel, {
        getNode: currentNode,
        notify: showToast,
        commit(attachments) {
            const current = currentNode();
            if (!current) throw new Error('This task or goal no longer exists.');
            if (!validAttachments(attachments.filter(attachmentLoaded))) throw new Error('Invalid attachments.');
            const before = current.attachments;
            current.attachments = attachments;
            if (new TextEncoder().encode(JSON.stringify(sharedWorkspace(workspace))).length > MAX_WORKSPACE_BYTES - 1024) {
                if (before === undefined) delete current.attachments; else current.attachments = before;
                throw new Error('Workspace is full (5 MB). Remove an attachment before adding more.');
            }
            saveWorkspace();
            renderWorkspace();
        },
    });
    const items = () => parseNotes(node.notes);
    const setItems = (list) => {
        const notes = formatNotes(list);
        if (notes) node.notes = notes;
        else delete node.notes;
    };
    const commit = (focusIndex, caret = 'end') => {
        saveWorkspace();
        renderWorkspace();
        if (focusIndex === 'title') focusTaskField(nodeId, '[data-node-title-input]', caret);
        else if (Number.isInteger(focusIndex)) focusTaskField(nodeId, `[data-item-text="${focusIndex}"]`, caret);
    };
    const singleLine = (field) => {
        const value = field.value.replace(/\s*\r?\n\s*/g, ' ');
        if (value !== field.value) field.value = value;
        autosizeField(field);
        return value;
    };
    panel.querySelectorAll('textarea').forEach(autosizeField);

    const titleInput = panel.querySelector('[data-node-title-input]');
    titleInput.addEventListener('input', () => {
        const value = singleLine(titleInput).trim();
        if (!value) return;
        node.title = value;
        const cardTitle = nodesLayerEl.querySelector(`[data-node-title="${nodeId}"]`);
        if (cardTitle) cardTitle.textContent = value;
        if (isRoot) renderTabs();
        saveWorkspace();
    });
    titleInput.addEventListener('blur', () => {
        if (titleInput.value.trim()) return;
        titleInput.value = node.title;
        autosizeField(titleInput);
    });
    titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            titleInput.blur();
        } else if (e.key === 'Enter' && !e.isComposing) {
            // Enter moves on to the list, starting it with a bullet if it is empty.
            e.preventDefault();
            if (!items().length) {
                setItems([{ type: 'bullet', done: false, text: '' }]);
                commit(0);
            } else {
                focusTaskField(nodeId, '[data-item-text="0"]', 'end');
            }
        }
    });

    panel.querySelectorAll('[data-item-text]').forEach((field) => {
        const index = Number(field.getAttribute('data-item-text'));
        field.addEventListener('input', () => {
            const list = items();
            if (!list[index]) return;
            list[index].text = singleLine(field);
            setItems(list);
            saveWorkspace();
        });
        field.addEventListener('keydown', (e) => {
            const atStart = field.selectionStart === 0 && field.selectionEnd === 0;
            const atEnd = field.selectionStart === field.value.length;
            if (e.key === 'Escape') {
                e.stopPropagation();
                field.blur();
            } else if (e.key === 'Enter' && !e.isComposing) {
                // Enter starts a new item of the same kind, carrying any text after the caret.
                e.preventDefault();
                const list = items();
                const current = list[index];
                if (!current) return;
                const after = field.value.slice(field.selectionEnd).trim();
                current.text = field.value.slice(0, field.selectionStart).trim();
                list.splice(index + 1, 0, { type: current.type, done: false, text: after });
                setItems(list);
                commit(index + 1, 'start');
            } else if (e.key === 'Backspace' && atStart && !field.value) {
                // Backspace in an empty item removes it.
                e.preventDefault();
                const list = items();
                list.splice(index, 1);
                setItems(list);
                commit(index > 0 ? index - 1 : 'title');
            } else if (e.key === 'ArrowUp' && atStart) {
                e.preventDefault();
                if (index > 0) focusTaskField(nodeId, `[data-item-text="${index - 1}"]`, 'end');
                else focusTaskField(nodeId, '[data-node-title-input]', 'end');
            } else if (e.key === 'ArrowDown' && atEnd) {
                const next = panel.querySelector(`[data-item-text="${index + 1}"]`);
                if (next) {
                    e.preventDefault();
                    focusTaskField(nodeId, `[data-item-text="${index + 1}"]`, 'start');
                }
            }
        });
    });

    panel.querySelectorAll('[data-item-check]').forEach((box) => {
        box.addEventListener('change', () => {
            const list = items();
            const item = list[Number(box.getAttribute('data-item-check'))];
            if (!item) return;
            item.done = box.checked;
            setItems(list);
            commit();
        });
    });
    panel.querySelectorAll('[data-item-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const list = items();
            const item = list[Number(btn.getAttribute('data-item-type'))];
            if (!item) return;
            item.type = item.type === 'check' ? 'bullet' : 'check';
            item.done = false;
            setItems(list);
            commit();
        });
    });
    panel.querySelectorAll('[data-item-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const list = items();
            list.splice(Number(btn.getAttribute('data-item-remove')), 1);
            setItems(list);
            commit();
        });
    });
    panel.querySelectorAll('[data-item-add]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const list = items();
            list.push({ type: btn.getAttribute('data-item-add') === 'check' ? 'check' : 'bullet', done: false, text: '' });
            setItems(list);
            commit(list.length - 1);
        });
    });
}

// Which editor field has the caret, so a re-render (such as a sync from another device)
// can put it back where it was.
function captureEditorFocus() {
    const field = document.activeElement;
    const panel = field?.closest?.('[data-node-details]');
    if (!panel || !nodesLayerEl?.contains(panel) || field.tagName !== 'TEXTAREA') return null;
    const itemIndex = field.getAttribute('data-item-text');
    return {
        nodeId: panel.getAttribute('data-node-details'),
        selector: itemIndex === null ? '[data-node-title-input]' : `[data-item-text="${itemIndex}"]`,
        start: field.selectionStart,
        end: field.selectionEnd,
    };
}

function restoreEditorFocus(saved) {
    if (!saved) return;
    const field = nodesLayerEl.querySelector(`[data-node-details="${saved.nodeId}"] ${saved.selector}`);
    if (!field) return;
    field.focus();
    field.setSelectionRange(Math.min(saved.start, field.value.length), Math.min(saved.end, field.value.length));
}

function renderOrganogram() {
    if (!svgEl || !nodesLayerEl || !headerStatsEl) return;
    const savedFocus = captureEditorFocus();
    if (assignShortIds(workspace)) saveWorkspace();
    const tab = getActiveTab();
    const root = tab.tree;
    const stats = computeProgress(root);

    headerStatsEl.textContent = `${stats.progress}% complete`;

    const positioned = layoutSubtree(root, 0, 0, 0, []);
    const posMap = new Map();
    let maxX = NODE_WIDTH;
    let maxY = NODE_HEIGHT;

    for (const item of positioned) {
        posMap.set(item.node.id, item);
        maxX = Math.max(maxX, item.x + NODE_WIDTH);
        maxY = Math.max(maxY, item.y + NODE_HEIGHT);
    }

    svgEl.setAttribute('width', String(maxX + 80));
    svgEl.setAttribute('height', String(maxY + 80));

    const paths = [];
    for (const item of positioned) {
        if (item.node.collapsed) continue;
        const children = item.node.children || [];
        const startX = item.x + NODE_WIDTH / 2;
        const startY = item.y + NODE_HEIGHT;
        for (const child of children) {
            const childPos = posMap.get(child.id);
            if (!childPos) continue;
            const endX = childPos.x + NODE_WIDTH / 2;
            const endY = childPos.y;
            const midY = (startY + endY) / 2;
            const strokeColor = child._progress === 100 ? '#10b981' : 'var(--connector-color)';
            paths.push(`<path d="M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round"></path>`);
        }
    }
    svgEl.innerHTML = paths.join('');

    nodesLayerEl.innerHTML = positioned.map(({ node, x, y, depth }) => {
        const theme = getDepthTheme(depth);
        const pct = node._progress ?? 0;
        const hasChildren = Array.isArray(node.children) && node.children.length > 0;
        const isRoot = depth === 0;
        const rootCd = isRoot ? formatCountdown(node.deadline) : null;

        const checks = checklistStats(node.notes);
        const titleHtml = `<div data-node-title="${node.id}" class="text-xs font-semibold text-slate-800 dark:text-slate-100 leading-snug line-clamp-2 cursor-pointer" title="Click to open and edit">${escapeHtml(node.title)}</div>`;

        const detailsOpen = openDetailIds.has(node.id);
        // The most recently opened dropdown sits on top of the others.
        const detailsLayer = detailsOpen ? 30 + [...openDetailIds].indexOf(node.id) : 0;
        let detailsHtml = '';
        if (detailsOpen) {
            const items = parseNotes(node.notes);
            const smallButton = 'px-2 py-0.5 rounded-md text-[11px] font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:border-indigo-300 dark:hover:border-indigo-500 transition-colors inline-flex items-center gap-1';
            const itemsHtml = items.map((item, index) => `
                        <div data-item-row class="group/item flex items-start gap-1.5 rounded-md px-1 -mx-1 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                            ${item.type === 'check'
                                ? `<input type="checkbox" data-item-check="${index}" ${item.done ? 'checked' : ''} class="mt-[3px] w-3.5 h-3.5 shrink-0 accent-emerald-500 cursor-pointer" aria-label="Tick item ${index + 1}">`
                                : '<span class="mt-[7px] mx-[4px] w-1.5 h-1.5 shrink-0 rounded-full bg-slate-400 dark:bg-slate-500"></span>'}
                            <textarea data-item-text="${index}" rows="1" placeholder="${item.type === 'check' ? 'To-do' : 'Write a sentence'}" class="flex-1 min-w-0 resize-none overflow-hidden bg-transparent text-xs leading-5 focus:outline-none placeholder:text-slate-400 ${item.type === 'check' && item.done ? 'line-through text-slate-400 dark:text-slate-500' : 'text-slate-800 dark:text-slate-100'}">${escapeHtml(item.text)}</textarea>
                            <button type="button" data-item-type="${index}" class="shrink-0 p-0.5 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 opacity-0 group-hover/item:opacity-100 focus:opacity-100" title="${item.type === 'check' ? 'Make it a bullet' : 'Make it a checkbox'}" aria-label="${item.type === 'check' ? 'Make item a bullet' : 'Make item a checkbox'}"><i data-lucide="${item.type === 'check' ? 'list' : 'list-checks'}" class="w-3 h-3"></i></button>
                            <button type="button" data-item-remove="${index}" class="shrink-0 p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 opacity-0 group-hover/item:opacity-100 focus:opacity-100" title="Remove item" aria-label="Remove item"><i data-lucide="x" class="w-3 h-3"></i></button>
                        </div>`).join('');
            detailsHtml = `
                <div data-node-details="${node.id}" class="absolute left-1/2 -translate-x-1/2 top-full mt-2 w-[320px] max-h-[70vh] overflow-y-auto z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-3 cursor-auto select-text">
                    <textarea data-node-title-input="${node.id}" rows="1" maxlength="10000" aria-label="Task title" class="w-full resize-none overflow-hidden bg-transparent text-sm font-semibold leading-snug text-slate-900 dark:text-slate-100 rounded-md px-1 -mx-1 py-0.5 border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-indigo-400 dark:focus:border-indigo-500 focus:outline-none">${escapeHtml(node.title)}</textarea>
                    <div data-node-items class="mt-2 space-y-0.5 max-h-72 overflow-y-auto">${itemsHtml}</div>
                    <div class="mt-2 flex items-center gap-1.5">
                        <button type="button" data-item-add="bullet" class="${smallButton}"><i data-lucide="list" class="w-3 h-3"></i>Bullet</button>
                        <button type="button" data-item-add="check" class="${smallButton}"><i data-lucide="list-checks" class="w-3 h-3"></i>Checkbox</button>
                        <span class="flex-1"></span>
                        <button type="button" data-node-copy-details="${node.id}" class="${smallButton}" title="Copy all details"><i data-lucide="copy" class="w-3 h-3"></i>Copy</button>
                        <button type="button" data-node-details-close="${node.id}" class="${smallButton}">Close</button>
                    </div>
                </div>`;
        }

        return `
            <div data-node-card="${node.id}" style="transform: translate3d(${x}px, ${y}px, 0); width: ${NODE_WIDTH}px; min-height: ${NODE_HEIGHT}px;${detailsOpen ? ` z-index: ${detailsLayer};` : ''}" class="pointer-events-auto cursor-pointer absolute top-0 left-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs rounded-2xl border ${theme.border} shadow-sm hover:shadow-md transition-shadow p-3 flex flex-col justify-between gap-2">
                <div class="flex items-center justify-between gap-1.5">
                    <span class="text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-md ${theme.badge}">${theme.label}</span>
                    <div class="flex items-center gap-1">
                        ${isRoot ? `
                            <button type="button" data-node-deadline="${node.id}" class="p-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 border border-slate-200/80 dark:border-slate-700/80 transition-colors" title="Set or edit goal deadline">
                                <i data-lucide="calendar-clock" class="w-3 h-3"></i>
                            </button>
                        ` : ''}
                        <button type="button" data-node-toggle="${node.id}" class="p-1 rounded-lg border transition-colors ${
                            pct === 100
                                ? 'bg-emerald-500 border-emerald-500 text-white'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-400 hover:border-emerald-400 dark:hover:border-emerald-500 hover:text-emerald-600 dark:hover:text-emerald-300'
                        }" title="${pct === 100 ? 'Mark incomplete' : 'Mark complete'}">
                            <i data-lucide="check" class="w-3 h-3"></i>
                        </button>
                        <button type="button" data-node-add="${node.id}" class="p-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 border border-slate-200/80 dark:border-slate-700/80 transition-colors" title="Add sub-task">
                            <i data-lucide="plus" class="w-3 h-3"></i>
                        </button>
                        ${!isRoot ? `
                            <button type="button" data-node-delete="${node.id}" class="p-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/80 text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 border border-slate-200/80 dark:border-slate-700/80 transition-colors" title="Delete task">
                                <i data-lucide="trash-2" class="w-3 h-3"></i>
                            </button>
                        ` : ''}
                    </div>
                </div>

                ${titleHtml}
                ${detailsHtml}

                <button type="button" data-node-attach="${node.id}" class="attachment-card-button" aria-label="Attach files to ${node.shortId}" title="Attach an image, script, or Markdown file"><i data-lucide="paperclip" class="w-3 h-3"></i>Attach files</button>

                ${isRoot ? `
                    <div data-node-countdown="${node.id}" class="${rootCd ? '' : 'hidden '}text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md border ${rootCd ? rootCd.badgeClass : ''}">${rootCd ? escapeHtml(rootCd.label) : ''}</div>
                ` : ''}

                <div class="space-y-1">
                    <div class="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        <button type="button" data-copy-text="${node.shortId}" data-copy-label="${node.shortId} copied" class="group min-w-0 inline-flex items-center gap-1 -ml-1 px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400 bg-slate-100/80 dark:bg-slate-800/80 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 transition-colors" title="Copy ${node.shortId}" aria-label="Copy task ID ${node.shortId}">
                            <span class="truncate">${node.shortId}</span>
                            <i data-lucide="copy" class="w-3 h-3 shrink-0 opacity-60 group-hover:opacity-100"></i>
                        </button>
                        <span class="shrink-0 inline-flex items-center gap-2">
                            ${node.attachments?.length ? `<span class="text-[10px]" title="Attached files">${node.attachments.length} file${node.attachments.length === 1 ? '' : 's'}</span>` : ''}
                            ${checks.total ? `<span data-node-checks="${node.id}" class="inline-flex items-center gap-0.5 font-mono text-[10px] ${checks.done === checks.total ? 'text-emerald-600 dark:text-emerald-400' : ''}" title="${checks.done} of ${checks.total} checkboxes ticked"><i data-lucide="list-checks" class="w-3 h-3"></i>${checks.done}/${checks.total}</span>` : ''}
                            <span class="font-mono font-semibold text-slate-700 dark:text-slate-200">${pct}%</span>
                        </span>
                    </div>
                    <div class="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div class="h-full ${theme.bar} transition-all duration-200" style="width: ${pct}%"></div>
                    </div>
                </div>

                ${hasChildren ? `
                    <button type="button" data-node-collapse="${node.id}" class="mx-auto -mb-5 px-2.5 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xs text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:border-indigo-300 dark:hover:border-indigo-500 transition-colors flex items-center gap-1">
                        <span>${node.collapsed ? `Expand (${node.children.length})` : 'Collapse'}</span>
                    </button>
                ` : ''}
            </div>
        `;
    }).join('');

    // A click anywhere on a card (except its buttons) opens or closes its editor dropdown.
    nodesLayerEl.querySelectorAll('[data-node-card]').forEach((card) => {
        const nodeId = card.getAttribute('data-node-card');
        card.addEventListener('click', (e) => {
            if (e.target.closest('button, input, textarea, [data-node-details]')) return;
            e.stopPropagation();
            if (openDetailIds.has(nodeId)) openDetailIds.delete(nodeId);
            else openDetailIds.add(nodeId);
            renderOrganogram();
        });
    });

    nodesLayerEl.querySelectorAll('[data-copy-text]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            copyText(btn.getAttribute('data-copy-text') || '', btn.getAttribute('data-copy-label') || 'Copied');
        });
    });
    nodesLayerEl.querySelectorAll('[data-node-copy-details]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            copyText(describeNode(tab, btn.getAttribute('data-node-copy-details')), 'Task details copied');
        });
    });
    nodesLayerEl.querySelectorAll('[data-node-details-close]').forEach((btn) => {
        btn.addEventListener('click', () => {
            openDetailIds.delete(btn.getAttribute('data-node-details-close'));
            renderOrganogram();
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-details]').forEach((panel) => {
        panel.addEventListener('click', (e) => e.stopPropagation());
        const nodeId = panel.getAttribute('data-node-details');
        const node = findNodeAndParent(root, nodeId)?.node;
        if (node) bindTaskEditor(panel, node, node === root);
    });

    nodesLayerEl.querySelectorAll('[data-node-attach]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nodeId = btn.getAttribute('data-node-attach');
            openDetailIds.add(nodeId);
            renderOrganogram();
            nodesLayerEl.querySelector(`[data-node-details="${nodeId}"] input[type="file"]`)?.click();
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-toggle]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nodeId = btn.getAttribute('data-node-toggle');
            const found = findNodeAndParent(root, nodeId);
            if (!found) return;
            const nextDone = (found.node._progress ?? 0) < 100;
            setSubtreeCompletion(found.node, nextDone);
            saveWorkspace();
            renderWorkspace();
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-add]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nodeId = btn.getAttribute('data-node-add');
            const found = findNodeAndParent(root, nodeId);
            if (!found) return;
            found.node.collapsed = false;
            const newChild = {
                id: generateId(),
                title: 'New Action Item',
                completed: false,
                collapsed: false,
                children: []
            };
            found.node.children.push(newChild);
            openDetailIds.add(newChild.id);
            saveWorkspace();
            renderWorkspace();
            focusTaskField(newChild.id, '[data-node-title-input]', 'all');
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-delete]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nodeId = btn.getAttribute('data-node-delete');
            const found = findNodeAndParent(root, nodeId);
            if (!found || !found.parent) return;
            const descCount = countDescendants(found.node);
            const performDelete = () => {
                found.parent.children = found.parent.children.filter((c) => c.id !== nodeId);
                saveWorkspace();
                renderWorkspace();
                showToast('Task removed');
            };
            if (descCount > 0) {
                openConfirmModal(
                    'Delete Branch',
                    `Delete "${found.node.title}" and ${descCount} nested sub-task${descCount > 1 ? 's' : ''}?`,
                    performDelete
                );
            } else {
                performDelete();
            }
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-collapse]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nodeId = btn.getAttribute('data-node-collapse');
            const found = findNodeAndParent(root, nodeId);
            if (!found) return;
            found.node.collapsed = !found.node.collapsed;
            saveWorkspace();
            renderOrganogram();
            if (lucide && typeof lucide.createIcons === 'function') {
                lucide.createIcons();
            }
        });
    });

    nodesLayerEl.querySelectorAll('[data-node-deadline]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            openDeadlineModal();
        });
    });

    if (lucide && typeof lucide.createIcons === 'function') {
        lucide.createIcons();
    }

    restoreEditorFocus(savedFocus);
    updateDeadlineCountdowns();
}

function renderWorkspace() {
    renderTabs();
    renderOrganogram();
    updateDeadlineCountdowns();
}

function openDeadlineModal() {
    const tab = getActiveTab();
    const backdrop = document.getElementById('deadline-modal-backdrop');
    const nameEl = document.getElementById('deadline-modal-goal-name');
    const inputEl = document.getElementById('deadline-input');
    const previewEl = document.getElementById('deadline-live-preview');
    const saveBtn = document.getElementById('deadline-save');
    const clearBtn = document.getElementById('deadline-clear');
    const cancelBtn = document.getElementById('deadline-cancel');
    const closeBtn = document.getElementById('deadline-modal-close');

    if (!backdrop || !inputEl || !previewEl) return;

    if (nameEl) nameEl.textContent = tab.tree.title;
    inputEl.value = toDatetimeLocalValue(tab.tree.deadline);

    const refreshPreview = () => {
        const cd = formatCountdown(inputEl.value);
        if (!cd) {
            previewEl.textContent = 'No deadline set';
            previewEl.className = 'text-[11px] font-mono bg-slate-50 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 rounded-xl px-3 py-2 text-slate-500 dark:text-slate-400';
        } else {
            previewEl.textContent = `${cd.label} • ${new Date(cd.iso).toLocaleString()}`;
            previewEl.className = `text-[11px] font-mono font-semibold rounded-xl px-3 py-2 border ${cd.badgeClass}`;
        }
    };

    refreshPreview();
    inputEl.oninput = refreshPreview;

    backdrop.classList.remove('hidden');
    backdrop.classList.add('flex');
    if (lucide && typeof lucide.createIcons === 'function') {
        lucide.createIcons();
    }

    const close = () => {
        backdrop.classList.add('hidden');
        backdrop.classList.remove('flex');
        inputEl.oninput = null;
    };

    if (closeBtn) closeBtn.onclick = close;
    if (cancelBtn) cancelBtn.onclick = close;
    backdrop.onclick = (e) => {
        if (e.target === backdrop) close();
    };

    if (clearBtn) {
        clearBtn.onclick = () => {
            tab.tree.deadline = null;
            saveWorkspace();
            renderWorkspace();
            close();
            showToast('Goal deadline cleared');
        };
    }

    if (saveBtn) {
        saveBtn.onclick = () => {
            const normalized = normalizeDeadline(inputEl.value);
            tab.tree.deadline = normalized;
            saveWorkspace();
            renderWorkspace();
            close();
            showToast(normalized ? 'Goal deadline saved' : 'Goal deadline cleared');
        };
    }
}

// ============================================================================
// VIEWPORT PAN, ZOOM, CENTER & MODALS
// ============================================================================

function applyTransform() {
    const tab = getActiveTab();
    const vp = tab.viewport;
    if (worldEl) {
        worldEl.style.transform = `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.scale})`;
    }
    if (zoomLabelEl) {
        zoomLabelEl.textContent = `${Math.round(vp.scale * 100)}%`;
    }
}

function centerTree(markInitialized = false) {
    const tab = getActiveTab();
    const positioned = layoutSubtree(tab.tree, 0, 0, 0, []);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const item of positioned) {
        minX = Math.min(minX, item.x);
        maxX = Math.max(maxX, item.x + NODE_WIDTH);
        minY = Math.min(minY, item.y);
        maxY = Math.max(maxY, item.y + NODE_HEIGHT);
    }
    if (!Number.isFinite(minX)) {
        minX = 0; maxX = NODE_WIDTH; minY = 0; maxY = NODE_HEIGHT;
    }

    const vw = viewportEl ? viewportEl.clientWidth : window.innerWidth;
    const vh = viewportEl ? viewportEl.clientHeight : window.innerHeight;
    const treeW = Math.max(1, maxX - minX);
    const treeH = Math.max(1, maxY - minY);

    const availW = Math.max(240, vw - 80);
    const availH = Math.max(200, vh - TOP_OFFSET - 80);
    const fitScale = Math.min(1, Math.max(0.35, Math.min(availW / treeW, availH / treeH)));

    tab.viewport.scale = Number(fitScale.toFixed(2));
    tab.viewport.x = Math.round((vw - treeW * tab.viewport.scale) / 2 - minX * tab.viewport.scale);
    tab.viewport.y = Math.round(TOP_OFFSET + Math.max(16, (availH - treeH * tab.viewport.scale) / 2) - minY * tab.viewport.scale);
    if (markInitialized) {
        tab.viewport.initialized = true;
    }

    saveWorkspace();
    applyTransform();
}

function setZoom(nextScale, anchorClientX, anchorClientY) {
    const tab = getActiveTab();
    const vp = tab.viewport;
    const clamped = Math.min(2.2, Math.max(0.25, Number(nextScale.toFixed(2))));

    if (viewportEl && typeof anchorClientX === 'number' && typeof anchorClientY === 'number') {
        const rect = viewportEl.getBoundingClientRect();
        const sx = anchorClientX - rect.left;
        const sy = anchorClientY - rect.top;
        const worldX = (sx - vp.x) / vp.scale;
        const worldY = (sy - vp.y) / vp.scale;
        vp.scale = clamped;
        vp.x = sx - worldX * vp.scale;
        vp.y = sy - worldY * vp.scale;
    } else {
        vp.scale = clamped;
    }

    vp.initialized = true;
    saveWorkspace();
    applyTransform();
}

function closeNodeDetails() {
    if (!openDetailIds.size) return;
    openDetailIds.clear();
    renderOrganogram();
}

function setupViewportInteractions() {
    // Any number of tasks can be open at once. Each stays open (while panning, zooming, or
    // clicking elsewhere) until its Close button or card is clicked; Escape closes them all.
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeNodeDetails();
    });
    if (viewportEl) {
        viewportEl.addEventListener('mousedown', (e) => {
            if (e.target.closest('[data-node-card]')) return;
            const tab = getActiveTab();
            pointerState.isDragging = true;
            pointerState.startX = e.clientX - tab.viewport.x;
            pointerState.startY = e.clientY - tab.viewport.y;
        });

        window.addEventListener('mousemove', (e) => {
            if (!pointerState.isDragging) return;
            const tab = getActiveTab();
            tab.viewport.x = e.clientX - pointerState.startX;
            tab.viewport.y = e.clientY - pointerState.startY;
            tab.viewport.initialized = true;
            applyTransform();
        });

        window.addEventListener('mouseup', () => {
            if (pointerState.isDragging) {
                pointerState.isDragging = false;
                saveWorkspace();
            }
        });

        viewportEl.addEventListener('wheel', (e) => {
            // Let long task text scroll inside its dropdown instead of zooming the map.
            if (e.target.closest('[data-node-details]')) return;
            e.preventDefault();
            const tab = getActiveTab();
            const factor = e.deltaY < 0 ? 1.1 : 0.9;
            setZoom(tab.viewport.scale * factor, e.clientX, e.clientY);
        }, { passive: false });

        let lastTouchDist = null;
        let touchPanStart = null;

        viewportEl.addEventListener('touchstart', (e) => {
            if (e.target.closest('[data-node-card]')) return;
            const tab = getActiveTab();
            if (e.touches.length === 1) {
                touchPanStart = {
                    x: e.touches[0].clientX - tab.viewport.x,
                    y: e.touches[0].clientY - tab.viewport.y
                };
                lastTouchDist = null;
            } else if (e.touches.length === 2) {
                touchPanStart = null;
                const dx = e.touches[0].clientX - e.touches[1].clientX;
                const dy = e.touches[0].clientY - e.touches[1].clientY;
                lastTouchDist = Math.hypot(dx, dy);
            }
        }, { passive: true });

        viewportEl.addEventListener('touchmove', (e) => {
            const tab = getActiveTab();
            if (e.touches.length === 1 && touchPanStart) {
                tab.viewport.x = e.touches[0].clientX - touchPanStart.x;
                tab.viewport.y = e.touches[0].clientY - touchPanStart.y;
                tab.viewport.initialized = true;
                applyTransform();
            } else if (e.touches.length === 2 && lastTouchDist) {
                e.preventDefault();
                const dx = e.touches[0].clientX - e.touches[1].clientX;
                const dy = e.touches[0].clientY - e.touches[1].clientY;
                const dist = Math.hypot(dx, dy);
                const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
                const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
                setZoom(tab.viewport.scale * (dist / lastTouchDist), midX, midY);
                lastTouchDist = dist;
            }
        }, { passive: false });

        viewportEl.addEventListener('touchend', () => {
            touchPanStart = null;
            lastTouchDist = null;
            saveWorkspace();
        });
    }

    bindClick('btn-zoom-in', () => setZoom(getActiveTab().viewport.scale + 0.15));
    bindClick('btn-zoom-out', () => setZoom(getActiveTab().viewport.scale - 0.15));
    bindClick('btn-center', () => centerTree(true));

    const tplBackdrop = document.getElementById('template-modal-backdrop');
    const openTplModal = () => {
        if (!tplBackdrop) return;
        tplBackdrop.classList.remove('hidden');
        tplBackdrop.classList.add('flex');
        if (lucide && typeof lucide.createIcons === 'function') {
            lucide.createIcons();
        }
    };
    const closeTplModal = () => {
        if (!tplBackdrop) return;
        tplBackdrop.classList.add('hidden');
        tplBackdrop.classList.remove('flex');
    };

    bindClick('btn-templates', openTplModal);
    bindClick('btn-import', () => document.getElementById('input-import').click());
    bindClick('btn-edit-deadline', openDeadlineModal);
    bindClick('template-modal-close', closeTplModal);
    if (tplBackdrop) {
        tplBackdrop.addEventListener('click', (e) => {
            if (e.target === tplBackdrop) closeTplModal();
        });
    }

    document.querySelectorAll('.template-choice').forEach((btn) => {
        btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-template') || 'blank';
            const dlInput = document.getElementById('new-goal-deadline');
            const deadline = dlInput && dlInput.value ? normalizeDeadline(dlInput.value) : null;
            executeMCPTool('create_goal', { template: key, deadline });
            if (dlInput) dlInput.value = '';
            closeTplModal();
            showToast('New goal tab created');
        });
    });

    bindClick('btn-export', async () => {
        let payload;
        try {
            payload = { version: 2, exportedAt: new Date().toISOString(), workspace: await inlineImages(workspace) };
        } catch (error) {
            showToast(error.message);
            return;
        }
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'goaal-workspace.json';
        a.click();
        URL.revokeObjectURL(url);
        showToast('Workspace exported as JSON');
    });

    const importInput = document.getElementById('input-import');
    if (importInput) {
        importInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const parsed = JSON.parse(String(reader.result || ''));
                    if (parsed.workspace && Array.isArray(parsed.workspace.tabs) && parsed.workspace.tabs.length > 0) {
                        parsed.workspace.tabs.forEach(tab => validateTreeAttachments(tab.tree));
                        workspace = parsed.workspace;
                    } else if (parsed.title) {
                        const importedTab = createTabObject(cloneWithFreshIds(parsed), false);
                        workspace.tabs.push(importedTab);
                        workspace.activeTabId = importedTab.id;
                    } else {
                        showToast('Unrecognized JSON format');
                        return;
                    }
                    saveWorkspace();
                    renderWorkspace();
                    centerTree(true);
                    showToast('Imported goal data');
                } catch (err) {
                    showToast('Invalid JSON file');
                }
            };
            reader.readAsText(file);
            importInput.value = '';
        });
    }
}

let pendingConfirmCallback = null;

function openConfirmModal(title, message, onConfirm) {
    const backdrop = document.getElementById('modal-backdrop');
    const titleEl = document.getElementById('modal-title');
    const msgEl = document.getElementById('modal-message');
    const confirmBtn = document.getElementById('modal-confirm');
    const cancelBtn = document.getElementById('modal-cancel');

    if (!backdrop || !titleEl || !msgEl || !confirmBtn || !cancelBtn) {
        if (typeof onConfirm === 'function') onConfirm();
        return;
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    pendingConfirmCallback = onConfirm;

    backdrop.classList.remove('hidden');
    backdrop.classList.add('flex');

    const cleanup = () => {
        backdrop.classList.add('hidden');
        backdrop.classList.remove('flex');
        pendingConfirmCallback = null;
        confirmBtn.onclick = null;
        cancelBtn.onclick = null;
    };

    cancelBtn.onclick = cleanup;
    confirmBtn.onclick = () => {
        const cb = pendingConfirmCallback;
        cleanup();
        if (typeof cb === 'function') cb();
    };
}

// ============================================================================
// PROGRESSIVE WEB APP (PWA) MANIFEST & SERVICE WORKER SETUP
// ============================================================================

function setupPWA() {
    // Vite generates the manifest and registers the service worker in production builds.
    const installBtn = document.getElementById('btn-pwa-install');
    const installLabel = document.getElementById('pwa-install-label');
    const installModal = document.getElementById('install-modal-backdrop');
    const installStatus = document.getElementById('install-modal-status');
    const statusBadge = document.getElementById('pwa-status-badge');
    const standalone = window.matchMedia('(display-mode: standalone)');
    let offlineState = import.meta.env.PROD ? 'pending' : 'dev';
    let updateReady = false;

    const isInstalled = () => standalone.matches || navigator.standalone === true;
    const openInstallModal = () => { installModal?.classList.remove('hidden'); installModal?.classList.add('flex'); };
    const closeInstallModal = () => { installModal?.classList.add('hidden'); installModal?.classList.remove('flex'); };

    const statusText = () => {
        if (updateReady) return 'Update ready. Refresh the page to use it.';
        if (offlineState === 'ready') return navigator.onLine ? 'Ready to work offline' : 'Offline. Keep working.';
        if (offlineState === 'failed') return 'Offline setup failed. Reopen while online to retry.';
        if (offlineState === 'dev') return navigator.onLine ? 'Offline mode works in the installed build' : 'Offline. Keep working.';
        if (offlineState === 'insecure') return navigator.onLine ? 'Use HTTPS to enable offline mode' : 'Offline. Keep working.';
        return navigator.onLine ? 'Offline setup pending' : 'Offline. Keep working.';
    };

    const update = () => {
        if (installBtn) {
            installBtn.classList.toggle('hidden', isInstalled());
            installBtn.classList.toggle('flex', !isInstalled());
        }
        const text = statusText();
        if (installStatus) installStatus.textContent = text;
        if (statusBadge) {
            const good = navigator.onLine && offlineState === 'ready' && !updateReady;
            statusBadge.textContent = navigator.onLine ? (good ? 'Offline Ready' : 'Online') : 'Offline Mode';
            statusBadge.title = text;
            statusBadge.className = navigator.onLine
                ? 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                : 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800';
        }
    };

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        if (installLabel) installLabel.textContent = 'Install app';
    });

    installBtn?.addEventListener('click', async () => {
        if (!deferredInstallPrompt) { openInstallModal(); return; }
        const event = deferredInstallPrompt;
        deferredInstallPrompt = null;
        if (installLabel) installLabel.textContent = 'Get the app';
        try {
            await event.prompt();
            const choice = await event.userChoice;
            if (choice?.outcome === 'accepted') showToast('Goaal installed');
        } catch {
            openInstallModal();
        }
    });

    document.getElementById('install-modal-close')?.addEventListener('click', closeInstallModal);
    installModal?.addEventListener('click', (e) => { if (e.target === installModal) closeInstallModal(); });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && installModal && !installModal.classList.contains('hidden')) closeInstallModal();
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        closeInstallModal();
        update();
        showToast('App installed to device');
    });

    standalone.addEventListener?.('change', update);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);

    if (import.meta.env.PROD) {
        if (!('serviceWorker' in navigator) || !window.isSecureContext) {
            offlineState = 'insecure';
        } else {
            navigator.serviceWorker.ready.then((registration) => {
                offlineState = 'ready';
                update();
                const watch = (worker) => worker?.addEventListener('statechange', () => {
                    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                        updateReady = true;
                        update();
                        showToast('Update ready. Refresh the page to use it.');
                    }
                });
                if (registration.waiting && navigator.serviceWorker.controller) updateReady = true;
                watch(registration.installing);
                registration.addEventListener('updatefound', () => watch(registration.installing));
                update();
            }).catch(() => { offlineState = 'failed'; update(); });
        }
    }
    update();
}

// ============================================================================
// MCP (MODEL CONTEXT PROTOCOL) & CLI AGENT ENGINE
// ============================================================================

const MCP_TOOLS = [
    {
        name: 'list_goals',
        description: 'List all goal tabs in the workspace with IDs, titles, deadlines, countdowns, and completion percentages.',
        inputSchema: { type: 'object', properties: {} }
    },
    {
        name: 'get_goal_map',
        description: 'Retrieve the full 2D task hierarchy, deadline, countdown, and progress metrics for a goal tab.',
        inputSchema: {
            type: 'object',
            properties: {
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' }
            }
        }
    },
    {
        name: 'create_goal',
        description: 'Create a new goal tab from a template ("blank", "webapp", "skill", "fitness") with optional title and deadline (ISO 8601).',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string' },
                template: { type: 'string', enum: ['blank', 'webapp', 'skill', 'fitness'] },
                deadline: { type: 'string', description: 'Optional ISO-8601 deadline timestamp or null.' }
            }
        }
    },
    {
        name: 'switch_goal',
        description: 'Switch the active goal tab by tabId.',
        inputSchema: {
            type: 'object',
            required: ['tabId'],
            properties: {
                tabId: { type: 'string', description: 'Target goal tab ID.' }
            }
        }
    },
    {
        name: 'rename_goal',
        description: 'Rename a goal tab and its root node title.',
        inputSchema: {
            type: 'object',
            required: ['title'],
            properties: {
                title: { type: 'string', description: 'New title for the goal.' },
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' }
            }
        }
    },
    {
        name: 'close_goal',
        description: 'Close a goal tab (at least one goal tab must remain).',
        inputSchema: {
            type: 'object',
            required: ['tabId'],
            properties: {
                tabId: { type: 'string', description: 'Goal tab ID to close.' }
            }
        }
    },
    {
        name: 'set_deadline',
        description: 'Set or clear the deadline timestamp for a goal tab.',
        inputSchema: {
            type: 'object',
            properties: {
                deadline: { type: ['string', 'null'], description: 'ISO-8601 timestamp or null to clear.' },
                tabId: { type: 'string', description: 'Optional goal tab ID; defaults to active tab.' }
            }
        }
    },
    {
        name: 'add_task',
        description: 'Add a milestone or sub-task under a parent node (defaults to active goal root).',
        inputSchema: {
            type: 'object',
            required: ['title'],
            properties: {
                title: { type: 'string' },
                parentId: { type: 'string' },
                completed: { type: 'boolean' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'rename_node',
        description: 'Rename any node (goal, milestone, or task) by nodeId.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'title'],
            properties: {
                nodeId: { type: 'string' },
                title: { type: 'string' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_collapsed',
        description: 'Collapse or expand a branch node by nodeId.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                collapsed: { type: 'boolean', description: 'If omitted, toggles current collapsed state.' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'toggle_task',
        description: 'Mark a task or branch completed/incomplete and recalculate progress roll-ups.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                completed: { type: 'boolean' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_notes',
        description: 'Replace a task\'s notes: one item per line, "- text" for a bullet sentence, "- [ ] text" or "- [x] text" for a checkbox. Ticked checkboxes count toward progress.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'notes'],
            properties: { nodeId: { type: 'string' }, notes: { type: 'string' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'add_note',
        description: 'Add a bullet sentence, or a checkbox with checkbox: true, to the end of a task\'s notes.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'text'],
            properties: { nodeId: { type: 'string' }, text: { type: 'string' }, checkbox: { type: 'boolean' }, done: { type: 'boolean' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'check_note',
        description: 'Tick or untick a checkbox in a task\'s notes by its number (1 = first item). Omitting done toggles it.',
        inputSchema: {
            type: 'object',
            required: ['nodeId', 'item'],
            properties: { nodeId: { type: 'string' }, item: { type: 'number' }, done: { type: 'boolean' }, tabId: { type: 'string' } }
        }
    },
    {
        name: 'delete_node',
        description: 'Delete a non-root task or branch from a goal map.',
        inputSchema: {
            type: 'object',
            required: ['nodeId'],
            properties: {
                nodeId: { type: 'string' },
                tabId: { type: 'string' }
            }
        }
    },
    {
        name: 'set_view',
        description: 'Center/fit the 2D organogram or set zoom scale / pan offset for the active goal.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['center', 'zoom', 'pan'] },
                scale: { type: 'number' },
                x: { type: 'number' },
                y: { type: 'number' }
            }
        }
    },
    {
        name: 'export_workspace',
        description: 'Export the full workspace JSON payload (tabs, trees, deadlines, and viewports).',
        inputSchema: { type: 'object', properties: {} }
    },
    {
        name: 'import_workspace',
        description: 'Import a workspace JSON object or single goal tree object.',
        inputSchema: {
            type: 'object',
            required: ['data'],
            properties: {
                data: { type: 'object' },
                mode: { type: 'string', enum: ['replace', 'append_tab'] }
            }
        }
    }
];

function serializeTreeSummary(node) {
    const countdown = formatCountdown(node.deadline);
    return {
        id: node.id,
        shortId: node.shortId,
        title: node.title,
        ...(node.notes ? { items: parseNotes(node.notes).map((item, index) => ({ item: index + 1, ...item })) } : {}),
        completed: Boolean(node.completed),
        progress: node._progress ?? 0,
        collapsed: Boolean(node.collapsed),
        deadline: node.deadline || null,
        countdown: countdown ? {
            remainingMs: countdown.diffMs,
            isOverdue: countdown.isOverdue,
            label: countdown.label
        } : null,
        children: (node.children || []).map(serializeTreeSummary)
    };
}

function executeMCPTool(toolName, input = {}) {
    const args = resolveIdArgs(workspace, input);
    switch (toolName) {
        case 'list_goals': {
            return {
                activeTabId: workspace.activeTabId,
                goals: workspace.tabs.map((t) => {
                    const stats = computeProgress(t.tree);
                    const cd = formatCountdown(t.tree.deadline);
                    return {
                        tabId: t.id,
                        rootId: t.tree.id,
                        title: t.tree.title,
                        progress: stats.progress,
                        completedLeaves: stats.completedLeaves,
                        totalLeaves: stats.totalLeaves,
                        deadline: t.tree.deadline || null,
                        countdown: cd ? {
                            remainingMs: cd.diffMs,
                            isOverdue: cd.isOverdue,
                            label: cd.label
                        } : null
                    };
                })
            };
        }
        case 'get_goal_map': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            computeProgress(tab.tree);
            return {
                tabId: tab.id,
                tree: serializeTreeSummary(tab.tree)
            };
        }
        case 'create_goal': {
            const tplKey = TEMPLATES[args.template] ? args.template : 'blank';
            const freshTree = cloneWithFreshIds(TEMPLATES[tplKey]);
            if (args.title && String(args.title).trim()) {
                freshTree.title = String(args.title).trim();
            }
            freshTree.deadline = normalizeDeadline(args.deadline);
            const newTab = createTabObject(freshTree, false);
            workspace.tabs.push(newTab);
            workspace.activeTabId = newTab.id;
            saveWorkspace();
            renderWorkspace();
            centerTree(true);
            return {
                tabId: newTab.id,
                rootId: freshTree.id,
                title: freshTree.title,
                deadline: freshTree.deadline
            };
        }
        case 'switch_goal': {
            const target = workspace.tabs.find((t) => t.id === args.tabId);
            if (!target) throw new Error(`Goal tab not found: ${args.tabId}`);
            workspace.activeTabId = target.id;
            editingNodeId = null;
            editingTabId = null;
            saveWorkspace();
            renderWorkspace();
            if (!target.viewport.initialized) centerTree(true);
            else applyTransform();
            return { activeTabId: target.id, title: target.tree.title };
        }
        case 'rename_goal': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const nextTitle = String(args.title || '').trim();
            if (!nextTitle) throw new Error('Goal title cannot be empty');
            tab.tree.title = nextTitle;
            saveWorkspace();
            renderWorkspace();
            return { tabId: tab.id, title: tab.tree.title };
        }
        case 'close_goal': {
            if (workspace.tabs.length <= 1) {
                throw new Error('Cannot close the last remaining goal tab');
            }
            const exists = workspace.tabs.some((t) => t.id === args.tabId);
            if (!exists) throw new Error(`Goal tab not found: ${args.tabId}`);
            workspace.tabs = workspace.tabs.filter((t) => t.id !== args.tabId);
            if (workspace.activeTabId === args.tabId) {
                workspace.activeTabId = workspace.tabs[0].id;
            }
            saveWorkspace();
            renderWorkspace();
            const cur = getActiveTab();
            if (!cur.viewport.initialized) centerTree(true);
            else applyTransform();
            return { closedTabId: args.tabId, activeTabId: workspace.activeTabId };
        }
        case 'set_deadline': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            if (args.deadline !== null && args.deadline !== undefined && args.deadline !== '') {
                const iso = normalizeDeadline(args.deadline);
                if (!iso) throw new Error(`Invalid deadline date: ${args.deadline}`);
                tab.tree.deadline = iso;
            } else {
                tab.tree.deadline = null;
            }
            saveWorkspace();
            renderWorkspace();
            const cd = formatCountdown(tab.tree.deadline);
            return {
                tabId: tab.id,
                title: tab.tree.title,
                deadline: tab.tree.deadline,
                countdown: cd ? cd.label : null
            };
        }
        case 'add_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const targetParentId = args.parentId || tab.tree.id;
            const found = findNodeAndParent(tab.tree, targetParentId);
            if (!found) throw new Error(`Parent node not found: ${targetParentId}`);
            if (!args.title || !String(args.title).trim()) {
                throw new Error('Task title is required');
            }

            found.node.collapsed = false;
            const newTask = {
                id: generateId(),
                title: String(args.title).trim(),
                completed: Boolean(args.completed),
                collapsed: false,
                children: []
            };
            found.node.children.push(newTask);
            saveWorkspace();
            renderWorkspace();
            return {
                added: newTask,
                parentId: found.node.id,
                tabId: tab.id
            };
        }
        case 'rename_node': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}`);
            const nextTitle = String(args.title || '').trim();
            if (!nextTitle) throw new Error('Node title cannot be empty');
            found.node.title = nextTitle;
            saveWorkspace();
            renderWorkspace();
            return { nodeId: found.node.id, title: found.node.title };
        }
        case 'set_collapsed': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}`);
            found.node.collapsed = typeof args.collapsed === 'boolean'
                ? args.collapsed
                : !found.node.collapsed;
            saveWorkspace();
            renderOrganogram();
            return { nodeId: found.node.id, collapsed: found.node.collapsed };
        }
        case 'toggle_task': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            computeProgress(tab.tree);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}`);
            const nextState = typeof args.completed === 'boolean'
                ? args.completed
                : (found.node._progress < 100);
            setSubtreeCompletion(found.node, nextState);
            saveWorkspace();
            renderWorkspace();
            const rootStats = computeProgress(tab.tree);
            return {
                nodeId: found.node.id,
                completed: nextState,
                goalProgress: rootStats.progress
            };
        }
        case 'set_notes':
        case 'add_note':
        case 'check_note': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : workspace.tabs.find((t) => findNodeAndParent(t.tree, args.nodeId)) || getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}`);
            const items = editNotes(found.node, toolName, args);
            saveWorkspace();
            renderWorkspace();
            computeProgress(tab.tree);
            return {
                nodeId: found.node.id,
                shortId: found.node.shortId,
                items,
                taskProgress: found.node._progress,
                goalProgress: tab.tree._progress
            };
        }
        case 'delete_node': {
            const tab = args.tabId
                ? workspace.tabs.find((t) => t.id === args.tabId)
                : getActiveTab();
            if (!tab) throw new Error(`Goal tab not found: ${args.tabId}`);
            const found = findNodeAndParent(tab.tree, args.nodeId);
            if (!found) throw new Error(`Node not found: ${args.nodeId}`);
            if (!found.parent) throw new Error('Cannot delete the root goal node; close the tab instead.');
            found.parent.children = found.parent.children.filter((c) => c.id !== args.nodeId);
            saveWorkspace();
            renderWorkspace();
            return { deletedNodeId: args.nodeId, parentId: found.parent.id };
        }
        case 'set_view': {
            const tab = getActiveTab();
            const action = args.action || 'center';
            if (action === 'center') {
                centerTree(true);
            } else if (action === 'zoom') {
                const targetScale = typeof args.scale === 'number' ? args.scale : tab.viewport.scale;
                setZoom(targetScale);
            } else if (action === 'pan') {
                if (typeof args.x === 'number') tab.viewport.x = args.x;
                if (typeof args.y === 'number') tab.viewport.y = args.y;
                tab.viewport.initialized = true;
                saveWorkspace();
                applyTransform();
            }
            return {
                tabId: tab.id,
                viewport: { ...tab.viewport }
            };
        }
        case 'export_workspace': {
            return {
                version: 2,
                exportedAt: new Date().toISOString(),
                workspace
            };
        }
        case 'import_workspace': {
            const payload = args.data;
            if (!payload || typeof payload !== 'object') {
                throw new Error('Import data must be a JSON object');
            }
            if (payload.workspace && Array.isArray(payload.workspace.tabs) && payload.workspace.tabs.length > 0) {
                payload.workspace.tabs.forEach(tab => validateTreeAttachments(tab.tree));
                if (args.mode === 'append_tab') {
                    payload.workspace.tabs.forEach((t) => {
                        const appended = createTabObject(cloneWithFreshIds(t.tree || TEMPLATES.blank), false);
                        workspace.tabs.push(appended);
                        workspace.activeTabId = appended.id;
                    });
                } else {
                    workspace = payload.workspace;
                }
            } else if (payload.title) {
                const importedTab = createTabObject(cloneWithFreshIds(payload), false);
                if (args.mode === 'replace') {
                    workspace = { tabs: [importedTab], activeTabId: importedTab.id };
                } else {
                    workspace.tabs.push(importedTab);
                    workspace.activeTabId = importedTab.id;
                }
            } else {
                throw new Error('Unrecognized workspace or goal tree payload');
            }
            saveWorkspace();
            renderWorkspace();
            centerTree(true);
            return {
                tabCount: workspace.tabs.length,
                activeTabId: workspace.activeTabId
            };
        }
        default:
            throw new Error(`Unknown MCP tool: ${toolName}`);
    }
}

function handleMCPRequest(rpcPayload) {
    const id = rpcPayload && Object.prototype.hasOwnProperty.call(rpcPayload, 'id') ? rpcPayload.id : null;
    try {
        if (!rpcPayload || rpcPayload.jsonrpc !== '2.0' || typeof rpcPayload.method !== 'string') {
            throw new Error('Invalid JSON-RPC 2.0 request');
        }

        if (rpcPayload.method === 'initialize') {
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion: '2024-11-05',
                    serverInfo: { name: 'goaal-mcp', version: '1.0.0' },
                    capabilities: { tools: {} }
                }
            };
        }

        if (rpcPayload.method === 'tools/list') {
            return {
                jsonrpc: '2.0',
                id,
                result: { tools: MCP_TOOLS }
            };
        }

        if (rpcPayload.method === 'tools/call') {
            const params = rpcPayload.params || {};
            const data = executeMCPTool(params.name, params.arguments || {});
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
                    structuredContent: data
                }
            };
        }

        throw new Error(`Unsupported MCP method: ${rpcPayload.method}`);
    } catch (err) {
        return {
            jsonrpc: '2.0',
            id,
            error: {
                code: -32601,
                message: err && err.message ? err.message : 'MCP execution error'
            }
        };
    }
}

function tokenizeCLI(commandLine) {
    const tokens = [];
    const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let match;
    while ((match = regex.exec(commandLine)) !== null) {
        tokens.push(match[1] ?? match[2] ?? match[3]);
    }
    return tokens;
}

function formatAsciiTree(node, prefix = '', isLast = true) {
    const pct = node._progress ?? 0;
    const mark = pct === 100 ? '[x]' : (pct > 0 ? '[~]' : '[ ]');
    const connector = prefix ? (isLast ? '└─ ' : '├─ ') : '';
    let out = `${prefix}${connector}${mark} ${node.title} (${pct}%) [${node.shortId || node.id}]\n`;
    const children = node.children || [];
    const childPrefix = prefix + (prefix ? (isLast ? '   ' : '│  ') : '');
    children.forEach((child, i) => {
        out += formatAsciiTree(child, childPrefix, i === children.length - 1);
    });
    return out;
}

function execCLICommand(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return '';

    const tokens = tokenizeCLI(trimmed);
    if (tokens[0] === 'goaal' || tokens[0] === 'goal-org') {
        tokens.shift();
    }

    const sub = tokens[0] || 'help';

    if (sub === 'help') {
        return [
            'Goaal CLI Commands:',
            '  goaal list                                                 List all goal tabs',
            '  goaal tree [tabId]                                         Print ASCII task organogram',
            '  goaal goal create "<title>" [--template key] [--deadline iso]  Create & switch to goal tab',
            '  goaal goal switch <tabId>                                  Switch active goal tab',
            '  goaal goal rename "<title>" [--tab id]                     Rename goal tab & root node',
            '  goaal goal close <tabId>                                   Close a goal tab',
            '  goaal deadline set <iso-or-datetime> [--tab id]            Set goal deadline',
            '  goaal deadline clear [--tab id]                            Clear goal deadline',
            '  goaal task add "<title>" [--parent id] [--done]            Add a task or milestone',
            '  goaal task rename <nodeId> "<title>"                       Rename any node',
            '  goaal task collapse <nodeId> [--expand]                    Collapse/expand a branch',
            '  goaal task toggle <nodeId> [--done|--undone]               Toggle task completion',
            '  goaal task delete <nodeId>                                 Delete a task node',
            '  goaal view center | zoom <scale> | pan <x> <y>             Control 2D viewport',
            '  goaal export                                               Output workspace JSON'
        ].join('\n');
    }

    if (sub === 'list') {
        const res = executeMCPTool('list_goals', {});
        return res.goals.map((g) => {
            const activeMark = g.tabId === res.activeTabId ? '* ' : '  ';
            const dlPart = g.countdown ? ` | ${g.countdown.label}` : '';
            return `${activeMark}${g.title} — ${g.progress}% (${g.completedLeaves}/${g.totalLeaves} tasks)${dlPart} [tab: ${g.tabId}]`;
        }).join('\n');
    }

    if (sub === 'tree') {
        const res = executeMCPTool('get_goal_map', { tabId: tokens[1] });
        const headerDl = res.tree.countdown ? `Deadline: ${res.tree.deadline} (${res.tree.countdown.label})\n` : '';
        return headerDl + formatAsciiTree(res.tree).trimEnd();
    }

    if (sub === 'goal' && tokens[1] === 'create') {
        const title = tokens[2] || 'New Agent Goal';
        let template = 'blank';
        let deadline;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--template' && tokens[i + 1]) {
                template = tokens[i + 1];
                i++;
            } else if (tokens[i] === '--deadline' && tokens[i + 1]) {
                deadline = tokens[i + 1];
                i++;
            }
        }
        const created = executeMCPTool('create_goal', { title, template, deadline });
        return `Created goal tab "${created.title}" (${created.tabId})${created.deadline ? ` with deadline ${created.deadline}` : ''}`;
    }

    if (sub === 'goal' && tokens[1] === 'switch') {
        const tabId = tokens[2];
        if (!tabId) return 'Error: tabId required. Example: goaal goal switch <tabId>';
        const switched = executeMCPTool('switch_goal', { tabId });
        return `Switched to goal "${switched.title}" (${switched.activeTabId})`;
    }

    if (sub === 'goal' && tokens[1] === 'rename') {
        const title = tokens[2];
        if (!title) return 'Error: new title required. Example: goaal goal rename "New Goal Title"';
        let tabId;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--tab' && tokens[i + 1]) {
                tabId = tokens[i + 1];
                i++;
            }
        }
        const renamed = executeMCPTool('rename_goal', { title, tabId });
        return `Renamed goal (${renamed.tabId}) to "${renamed.title}"`;
    }

    if (sub === 'goal' && tokens[1] === 'close') {
        const tabId = tokens[2];
        if (!tabId) return 'Error: tabId required. Example: goaal goal close <tabId>';
        const closed = executeMCPTool('close_goal', { tabId });
        return `Closed goal tab ${closed.closedTabId}; active tab is now ${closed.activeTabId}`;
    }

    if (sub === 'deadline') {
        const action = tokens[1];
        let tabId;
        for (let i = 2; i < tokens.length; i++) {
            if (tokens[i] === '--tab' && tokens[i + 1]) {
                tabId = tokens[i + 1];
                i++;
            }
        }
        if (action === 'clear') {
            const cleared = executeMCPTool('set_deadline', { deadline: null, tabId });
            return `Cleared deadline for "${cleared.title}"`;
        }
        if (action === 'set') {
            const val = tokens[2];
            if (!val) return 'Error: provide a deadline date/time. Example: goaal deadline set 2026-12-31T23:59:00';
            const updated = executeMCPTool('set_deadline', { deadline: val, tabId });
            return `Set deadline for "${updated.title}" -> ${updated.deadline} (${updated.countdown})`;
        }
        return 'Usage: goaal deadline set <iso-datetime> | goaal deadline clear';
    }

    if (sub === 'task' && tokens[1] === 'add') {
        const title = tokens[2];
        if (!title) return 'Error: task title required. Example: goaal task add "Draft spec"';
        let parentId;
        let completed = false;
        for (let i = 3; i < tokens.length; i++) {
            if (tokens[i] === '--parent' && tokens[i + 1]) {
                parentId = tokens[i + 1];
                i++;
            } else if (tokens[i] === '--done') {
                completed = true;
            }
        }
        const added = executeMCPTool('add_task', { title, parentId, completed });
        return `Added task "${added.added.title}" [${added.added.id}] under ${added.parentId}`;
    }

    if (sub === 'task' && tokens[1] === 'rename') {
        const nodeId = tokens[2];
        const title = tokens[3];
        if (!nodeId || !title) return 'Error: usage is goaal task rename <nodeId> "<title>"';
        const renamed = executeMCPTool('rename_node', { nodeId, title });
        return `Renamed node ${renamed.nodeId} to "${renamed.title}"`;
    }

    if (sub === 'task' && tokens[1] === 'collapse') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required. Example: goaal task collapse <nodeId> [--expand]';
        const collapsed = tokens.includes('--expand') ? false : true;
        const state = executeMCPTool('set_collapsed', { nodeId, collapsed });
        return `Node ${state.nodeId} ${state.collapsed ? 'collapsed' : 'expanded'}`;
    }

    if (sub === 'task' && tokens[1] === 'toggle') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required. Example: goaal task toggle <nodeId>';
        let completed;
        if (tokens.includes('--done')) completed = true;
        if (tokens.includes('--undone')) completed = false;
        const toggled = executeMCPTool('toggle_task', { nodeId, completed });
        return `Node ${toggled.nodeId} completed=${toggled.completed} (Goal progress: ${toggled.goalProgress}%)`;
    }

    if (sub === 'task' && tokens[1] === 'note') {
        const action = tokens[2];
        const nodeId = tokens[3];
        const value = tokens[4];
        const usage = 'Usage: goaal task note add <id> "<text>" [--check] [--done] | task note check <id> <n> [--done|--undone] | task note set <id> "<notes>"';
        if (!nodeId || value === undefined) return usage;
        let result;
        if (action === 'add') {
            result = executeMCPTool('add_note', { nodeId, text: value, checkbox: tokens.includes('--check'), done: tokens.includes('--done') });
        } else if (action === 'check') {
            const done = tokens.includes('--done') ? true : tokens.includes('--undone') ? false : undefined;
            result = executeMCPTool('check_note', { nodeId, item: Number(value), done });
        } else if (action === 'set') {
            result = executeMCPTool('set_notes', { nodeId, notes: value.replace(/\\n/g, '\n') });
        } else {
            return usage;
        }
        const lines = result.items.map((item) => `  ${item.item}. ${item.type === 'check' ? (item.done ? '[x]' : '[ ]') : '-'} ${item.text}`);
        return [`${result.shortId}: ${result.taskProgress}% (Goal progress: ${result.goalProgress}%)`, ...lines].join('\n');
    }

    if (sub === 'task' && tokens[1] === 'delete') {
        const nodeId = tokens[2];
        if (!nodeId) return 'Error: nodeId required.';
        const deleted = executeMCPTool('delete_node', { nodeId });
        return `Deleted node ${deleted.deletedNodeId}`;
    }

    if (sub === 'view') {
        const action = tokens[1] || 'center';
        if (action === 'center') {
            const res = executeMCPTool('set_view', { action: 'center' });
            return `Centered viewport (${Math.round(res.viewport.scale * 100)}%)`;
        }
        if (action === 'zoom') {
            const scale = Number(tokens[2]);
            if (Number.isNaN(scale)) return 'Error: provide a numeric scale (e.g. goaal view zoom 1.25)';
            const res = executeMCPTool('set_view', { action: 'zoom', scale });
            return `Zoom set to ${Math.round(res.viewport.scale * 100)}%`;
        }
        if (action === 'pan') {
            const x = Number(tokens[2]);
            const y = Number(tokens[3]);
            if (Number.isNaN(x) || Number.isNaN(y)) return 'Error: usage is goaal view pan <x> <y>';
            const res = executeMCPTool('set_view', { action: 'pan', x, y });
            return `Panned viewport to (${res.viewport.x}, ${res.viewport.y})`;
        }
        return 'Usage: goaal view center | zoom <scale> | pan <x> <y>';
    }

    if (sub === 'export') {
        return JSON.stringify(executeMCPTool('export_workspace', {}), null, 2);
    }

    return `Unknown command: "${trimmed}". Type "goaal help" for available commands.`;
}

// Expose programmatic Agent API on window
window.GoalOrganogramAgent = {
    tools: MCP_TOOLS,
    handleMCP: handleMCPRequest,
    callTool: executeMCPTool,
    execCLI: execCLICommand
};

function setupAgentBridgeUI() {
    const backdrop = document.getElementById('agent-modal-backdrop');
    const outputEl = document.getElementById('bridge-output');
    const cliInput = document.getElementById('cli-input');
    const cliForm = document.getElementById('cli-form');
    const mcpInput = document.getElementById('mcp-json-input');
    const schemaPreview = document.getElementById('mcp-schema-preview');

    const panelCli = document.getElementById('bridge-panel-cli');
    const panelMcp = document.getElementById('bridge-panel-mcp');
    const panelManifest = document.getElementById('bridge-panel-manifest');

    const tabCli = document.getElementById('bridge-tab-cli');
    const tabMcp = document.getElementById('bridge-tab-mcp');
    const tabManifest = document.getElementById('bridge-tab-manifest');

    if (schemaPreview) {
        schemaPreview.textContent = JSON.stringify({
            server: 'goaal-mcp',
            protocol: 'MCP / JSON-RPC 2.0',
            tools: MCP_TOOLS
        }, null, 2);
    }

    const mcpPresets = {
        'tools/list': { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
        'list_goals': { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_goals', arguments: {} } },
        'get_goal_map': { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_goal_map', arguments: {} } },
        'create_goal': {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'create_goal', arguments: { title: 'AI Agent Roadmap', template: 'blank' } }
        },
        'add_task': {
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'add_task', arguments: { title: 'Verify offline sync', completed: false } }
        },
        'set_view': {
            jsonrpc: '2.0',
            id: 6,
            method: 'tools/call',
            params: { name: 'set_view', arguments: { action: 'center' } }
        }
    };

    if (mcpInput && !mcpInput.value.trim()) {
        mcpInput.value = JSON.stringify(mcpPresets['list_goals'], null, 2);
    }

    const setBridgeTab = (mode) => {
        if (panelCli) panelCli.classList.toggle('hidden', mode !== 'cli');
        if (panelMcp) panelMcp.classList.toggle('hidden', mode !== 'mcp');
        if (panelManifest) panelManifest.classList.toggle('hidden', mode !== 'manifest');

        const activeCls = 'px-3 py-1.5 text-xs font-semibold rounded-xl bg-slate-900 text-white transition-colors';
        const idleCls = 'px-3 py-1.5 text-xs font-semibold rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';
        if (tabCli) tabCli.className = mode === 'cli' ? activeCls : idleCls;
        if (tabMcp) tabMcp.className = mode === 'mcp' ? activeCls : idleCls;
        if (tabManifest) tabManifest.className = mode === 'manifest' ? activeCls : idleCls;
    };

    bindClick('bridge-tab-cli', () => setBridgeTab('cli'));
    bindClick('bridge-tab-mcp', () => setBridgeTab('mcp'));
    bindClick('bridge-tab-manifest', () => setBridgeTab('manifest'));

    const openAgentModal = () => {
        if (!backdrop) return;
        backdrop.classList.remove('hidden');
        backdrop.classList.add('flex');
        if (lucide && typeof lucide.createIcons === 'function') {
            lucide.createIcons();
        }
    };

    const closeAgentModal = () => {
        if (!backdrop) return;
        backdrop.classList.add('hidden');
        backdrop.classList.remove('flex');
    };

    bindClick('btn-agent-bridge', openAgentModal);
    bindClick('agent-modal-close', closeAgentModal);
    if (backdrop) {
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeAgentModal();
        });
    }

    document.querySelectorAll('.cli-preset').forEach((btn) => {
        btn.addEventListener('click', () => {
            const cmd = btn.getAttribute('data-cli') || '';
            if (cliInput) cliInput.value = cmd;
            if (outputEl) outputEl.textContent = execCLICommand(cmd);
        });
    });

    if (cliForm) {
        cliForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const cmd = cliInput ? cliInput.value : '';
            if (outputEl) outputEl.textContent = execCLICommand(cmd);
        });
    }

    document.querySelectorAll('.mcp-preset').forEach((btn) => {
        btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-mcp-preset');
            if (mcpInput && mcpPresets[key]) {
                mcpInput.value = JSON.stringify(mcpPresets[key], null, 2);
                const rpcResp = handleMCPRequest(mcpPresets[key]);
                if (outputEl) outputEl.textContent = JSON.stringify(rpcResp, null, 2);
            }
        });
    });

    bindClick('btn-run-mcp', () => {
        if (!mcpInput || !outputEl) return;
        try {
            const parsed = JSON.parse(mcpInput.value);
            const resp = handleMCPRequest(parsed);
            outputEl.textContent = JSON.stringify(resp, null, 2);
        } catch (err) {
            outputEl.textContent = JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON payload' }
            }, null, 2);
        }
    });

    bindClick('btn-copy-bridge-output', () => {
        if (!outputEl) return;
        const helper = document.createElement('textarea');
        helper.value = outputEl.textContent || '';
        document.body.appendChild(helper);
        helper.select();
        try {
            document.execCommand('copy');
            showToast('Console output copied');
        } catch (err) {
            showToast('Could not copy output');
        }
        document.body.removeChild(helper);
    });
}

// ============================================================================
// INITIALIZATION
// ============================================================================
async function initApp() {
    if (import.meta.env.DEV && 'serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        const developmentWorkers = registrations.filter(registration =>
            [registration.active, registration.waiting, registration.installing]
                .some(worker => worker?.scriptURL.includes('/dev-sw.js')));
        if (developmentWorkers.length) {
            await Promise.all(developmentWorkers.map(registration => registration.unregister()));
            window.location.reload();
            return;
        }
    }
    viewportEl = document.getElementById('viewport');
    worldEl = document.getElementById('world');
    svgEl = document.getElementById('connectors-svg');
    nodesLayerEl = document.getElementById('nodes-layer');
    tabsContainerEl = document.getElementById('tabs-container');
    zoomLabelEl = document.getElementById('zoom-label');
    headerStatsEl = document.getElementById('header-stats');

    workspaceSync = createWorkspaceSync({
        getWorkspace: () => sharedWorkspace(workspace),
        applyWorkspace: applySharedWorkspace,
        hasLocalData: hasLocalWorkspace,
        isEditing: () => Boolean(editingNodeId || editingTabId || pointerState.isDragging),
        onStatus: (message, state) => {
            const badge = document.getElementById('save-status');
            if (!badge) return;
            badge.textContent = message;
            badge.dataset.state = state;
        },
    });
    await workspaceSync.start();
    // The sync cache now holds the goals, so the old full copy only wastes quota.
    if (localStorage.getItem(SYNC_KEY) !== null) localStorage.removeItem(WORKSPACE_STORAGE_KEY);

    const menu = document.getElementById('workspace-menu');
    menu.addEventListener('click', (event) => {
        if (event.target.closest('button')) menu.open = false;
    });
    document.addEventListener('click', (event) => {
        if (!menu.contains(event.target)) menu.open = false;
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu.open) {
            menu.open = false;
            menu.querySelector('summary').focus();
        }
    });

    setupPWA();
    setupAgentBridgeUI();

    if (lucide && typeof lucide.createIcons === 'function') {
        lucide.createIcons();
    }

    setupViewportInteractions();
    renderWorkspace();

    const initialTab = getActiveTab();
    if (!initialTab.viewport.initialized) {
        centerTree(true);
    } else {
        applyTransform();
    }

    // Live 1-second countdown tick for deadlines
    setInterval(updateDeadlineCountdowns, 1000);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}

window.addEventListener('resize', () => {
    applyTransform();
});
