// Moving a task by its wire, as in ComfyUI. A drag starts at the dot on top of a task or on its wire, and
// looks for a new parent. Dropped on a card, the task moves there. Dropped anywhere else, nothing changes.
import { computed } from 'vue';
import { isInside } from '../../../server/src/shared/move-task.ts';
import { NODE_HEIGHT, NODE_WIDTH, findNodeAndParent, wirePath } from './model.ts';
import type { PositionedNode } from './model.ts';
import { activeLayout, getActiveTab, moveNode, openMoveDialog, panBy, panTo, state } from './store.ts';

export interface WireDrag {
    // The task that moves. The wire stays connected to it.
    from: string;
    // The pointer, in the map's own pixels.
    x: number;
    y: number;
    // False until the pointer has really moved, so a click is not a drag.
    moved: boolean;
    // The cards it can't go under.
    blocked: string[];
    // The card under the pointer.
    over: string | null;
}

const DRAG_START = 5;
// A drop this close to a card still counts, in map units.
const NEAR = 14;
// Near an edge the map moves along. The header covers the top.
const EDGE = 48;
const TOP_EDGE = 116;
const EDGE_SPEED = 14;

const cardOf = (id: string): PositionedNode | undefined => activeLayout.value.nodes.find(item => item.node.id === id);
const top = ({ x, y }: PositionedNode) => ({ x: x + NODE_WIDTH / 2, y });
const bottom = ({ x, y }: PositionedNode) => ({ x: x + NODE_WIDTH / 2, y: y + NODE_HEIGHT });

function toMap(x: number, y: number): { x: number; y: number } {
    const view = getActiveTab().viewport;
    return { x: (x - view.x) / view.scale, y: (y - view.y) / view.scale };
}

// The loose wire. Over a card that it can connect to, it snaps there.
export const looseWire = computed<string | null>(() => {
    const wire = state.ui.wire;
    const fixed = wire?.moved ? cardOf(wire.from) : undefined;
    if (!wire || !fixed) return null;
    const card = wire.over && !wire.blocked.includes(wire.over) ? cardOf(wire.over) : undefined;
    const pointer = toMap(wire.x, wire.y);
    return wirePath(card ? bottom(card) : pointer, top(fixed));
});

// The parent it has, the task itself and its own subtasks.
function blockedFor(from: string): string[] {
    const tree = getActiveTab().tree;
    const found = findNodeAndParent(tree, from);
    if (!found) return [];
    return activeLayout.value.nodes.map(item => item.node.id).filter(id => id === found.parent?.id || isInside(found.node, id));
}

function cardAt(x: number, y: number): string | null {
    const point = toMap(x, y);
    const near = (item: PositionedNode, room: number): boolean =>
        point.x >= item.x - room && point.x <= item.x + NODE_WIDTH + room && point.y >= item.y - room && point.y <= item.y + NODE_HEIGHT + room;
    const { nodes } = activeLayout.value;
    return (nodes.find(item => near(item, 0)) ?? nodes.find(item => near(item, NEAR)))?.node.id ?? null;
}

// The header, zoom bar, chat or an open editor is there. A card behind it is out of sight, so it can't be meant.
function isCovered(clientX: number, clientY: number): boolean {
    const there = document.elementFromPoint(clientX, clientY);
    return !there?.closest('#viewport') || Boolean(there.closest('[data-map-controls], [data-node-details]'));
}

// `click`: started on the dot of a task, where a press without a drag opens the list of places.
export function startWire(event: PointerEvent, from: string, click = false): void {
    if (event.button !== 0 || !event.isPrimary || state.ui.wire) return;
    const map = document.getElementById('viewport')?.getBoundingClientRect();
    const place = (at: PointerEvent) => ({ x: at.clientX - (map?.left ?? 0), y: at.clientY - (map?.top ?? 0) });
    const start = place(event);
    state.ui.wire = { from, ...start, moved: false, blocked: blockedFor(from), over: null };
    const wire = state.ui.wire;
    const goal = getActiveTab().id;
    const listeners = new AbortController();
    const { signal } = listeners;
    let frame = 0;

    const update = (): void => { wire.over = isCovered(wire.x + (map?.left ?? 0), wire.y + (map?.top ?? 0)) ? null : cardAt(wire.x, wire.y); };
    // Closer to the edge is faster.
    const speed = (at: number, size: number, first: number): number =>
        at < first ? Math.min(1, (first - at) / first) * EDGE_SPEED : at > size - EDGE ? -Math.min(1, (at - size + EDGE) / EDGE) * EDGE_SPEED : 0;
    const follow = (): void => {
        const { width, height } = state.ui.viewportSize;
        const [dx, dy] = [speed(wire.x, width, EDGE), speed(wire.y, height, TOP_EDGE)];
        if (dx || dy) panBy(dx, dy);
        // The wheel can have moved the map too.
        update();
        frame = requestAnimationFrame(follow);
    };
    const stop = (): void => {
        listeners.abort();
        cancelAnimationFrame(frame);
        state.ui.wire = null;
        // Remembers where the map is now.
        if (wire.moved) panTo(undefined, undefined);
    };

    window.addEventListener('pointermove', event => {
        if (!event.isPrimary) return;
        // The release got lost, for example to a menu of the browser.
        if (!event.buttons) { stop(); return; }
        Object.assign(wire, place(event));
        if (!wire.moved) {
            if (Math.hypot(wire.x - start.x, wire.y - start.y) < DRAG_START) return;
            wire.moved = true;
            frame = requestAnimationFrame(follow);
        }
        update();
    }, { signal });
    window.addEventListener('pointerup', event => {
        if (!event.isPrimary) return;
        Object.assign(wire, place(event));
        update();
        const { moved, over } = wire;
        stop();
        if (!moved) { if (click) openMoveDialog(from); return; }
        // The browser may send a click after the drag. It must not open the card it ends on.
        const ignore = (event: MouseEvent): void => event.stopPropagation();
        window.addEventListener('click', ignore, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', ignore, { capture: true }));
        // Another goal can have opened meanwhile.
        if (!over || getActiveTab().id !== goal || wire.blocked.includes(over)) return;
        moveNode(from, over, 'stay');
    }, { signal });
    // Two fingers zoom the map. That must not move the task too.
    window.addEventListener('pointerdown', event => { if (!event.isPrimary) stop(); }, { signal, capture: true });
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        // Only the drag stops: an open editor stays open.
        event.preventDefault();
        event.stopImmediatePropagation();
        stop();
    }, { signal, capture: true });
    window.addEventListener('pointercancel', stop, { signal });
    window.addEventListener('blur', stop, { signal });
}
