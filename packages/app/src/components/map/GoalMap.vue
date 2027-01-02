<!--
  The goal map canvas (legacy #viewport): dotted grid, a transformed #world holding the SVG
  connectors and the cards, mouse and touch navigation, the chat button and the zoom bar.
  Editors stay open while panning or zooming; Escape (handled in App.vue) closes them all.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import { Maximize2, MessageCircle, ZoomIn, ZoomOut } from '@lucide/vue';
import {
    activeLayout, activeTab, centerTree, endPan, ensureViewInitialized, movePan, panBy, panTo,
    setViewportSize, setZoom, startPan, state, worldTransform, zoomIn, zoomLabel, zoomOut,
} from '../../app/store.ts';
import { chat, toggleChat } from '../../app/chat.ts';
import { canEdit } from '../../app/access.ts';
import { looseWire, startWire } from '../../app/wires.ts';
import NodeCard from './NodeCard.vue';

const viewport = ref<HTMLElement | null>(null);

function closestIn(target: EventTarget | null, selector: string): boolean {
    return target instanceof Element && target.closest(selector) !== null;
}

// Viewport-local point for setZoom's anchor.
function localPoint(clientX: number, clientY: number): { x: number; y: number } {
    const rect = viewport.value?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
}

// --- Mouse pan ---------------------------------------------------------------

const spaceHeld = ref(false);
const MIDDLE_BUTTON = 4;
const PRIMARY_BUTTON = 1;

function onKeyDown(e: KeyboardEvent): void {
    if (e.code !== 'Space' || e.repeat || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    // Keep normal typing and keyboard activation of focused controls.
    if (e.target !== document.body && e.target !== viewport.value) return;
    e.preventDefault();
    spaceHeld.value = true;
}

function onKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space') spaceHeld.value = false;
}

function resetNavigation(): void {
    spaceHeld.value = false;
    gestureScale = null;
    onTouchEnd();
}

function onMouseDown(e: MouseEvent): void {
    if (closestIn(e.target, '[data-map-controls], [data-node-details]')) return;
    if (e.button !== 1 && (e.button !== 0 || closestIn(e.target, '[data-node-card], [data-wire]'))) return;
    if (e.button === 1 || spaceHeld.value) e.preventDefault();
    startPan(e.clientX, e.clientY);
}

function onWindowMouseMove(e: MouseEvent): void {
    if (state.ui.panning) movePan(e.clientX, e.clientY);
}

function onWindowMouseUp(e: MouseEvent): void {
    if (!(e.buttons & (PRIMARY_BUTTON | MIDDLE_BUTTON))) endPan();
}

// Browsers scroll even a clipped box to keep the cursor in view while typing in a card near the
// edge. Turn that into a pan, or the map jumps back when the field closes and clicks miss.
function onScroll(): void {
    const el = viewport.value;
    if (!el || (!el.scrollLeft && !el.scrollTop)) return;
    panBy(-el.scrollLeft, -el.scrollTop);
    el.scrollTo(0, 0);
}

// --- Mouse wheel and trackpad --------------------------------------------------

function onWheel(e: WheelEvent): void {
    if (closestIn(e.target, '[data-node-details], [data-map-controls]')) return;
    e.preventDefault();
    const middleHeld = Boolean(e.buttons & MIDDLE_BUTTON);
    if (gestureScale !== null || (state.ui.panning && !middleHeld)) return;

    // Firefox can send lines or pages instead of CSS pixels.
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? state.ui.viewportSize.height : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (!dx && !dy) return;

    const { x, y, scale } = activeTab.value.viewport;
    // Chromium and Firefox send trackpad pinches as Ctrl+wheel, including on Mac.
    const modifier = e.ctrlKey || e.metaKey;
    if (dy && (middleHeld || (!e.shiftKey && (modifier || state.ui.wheelZoom)))) {
        // Limit big wheel ticks, and make opposite zoom steps cancel each other.
        const step = Math.max(-0.1, Math.min(0.1, dy / 100));
        setZoom(scale * Math.exp(-step), localPoint(e.clientX, e.clientY));
        if (state.ui.panning) startPan(e.clientX, e.clientY);
    } else if (e.shiftKey) {
        // Some browsers already swap the axes for Shift+wheel.
        const delta = dy || dx;
        if (modifier) panTo(x, y - delta);
        else panTo(x - delta, y);
    } else {
        panTo(x - dx, y - dy);
    }
}

// Safari delivers trackpad pinches as gesture events with a cumulative scale.
let gestureScale: number | null = null;

function onGesture(e: Event): void {
    if (e.type === 'gesturestart') {
        if (lastTouchDist !== null || state.ui.panning || closestIn(e.target, '[data-node-details], [data-map-controls]')) return;
        gestureScale = activeTab.value.viewport.scale;
    }
    if (gestureScale === null) return;
    e.preventDefault();
    if (e.type === 'gestureend') {
        gestureScale = null;
    } else if (e.type === 'gesturechange' && lastTouchDist === null) {
        const event = e as MouseEvent & { scale: number };
        if (!Number.isFinite(event.scale) || event.scale <= 0) return;
        setZoom(gestureScale * event.scale, localPoint(event.clientX, event.clientY));
    }
}

// --- Touch: one-finger pan, two-finger pinch -------------------------------------

let lastTouchDist: number | null = null;

function touchDistance(touches: TouchList): number {
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

function onTouchStart(e: TouchEvent): void {
    if (closestIn(e.target, '[data-node-card], [data-wire], [data-map-controls]')) return;
    if (e.touches.length === 1) {
        startPan(e.touches[0].clientX, e.touches[0].clientY);
        lastTouchDist = null;
    } else if (e.touches.length === 2) {
        endPan();
        lastTouchDist = touchDistance(e.touches);
    }
}

function onTouchMove(e: TouchEvent): void {
    if (e.touches.length === 1 && state.ui.panning) {
        movePan(e.touches[0].clientX, e.touches[0].clientY);
    } else if (e.touches.length === 2 && lastTouchDist) {
        e.preventDefault();
        const dist = touchDistance(e.touches);
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        setZoom(activeTab.value.viewport.scale * (dist / lastTouchDist), localPoint(midX, midY));
        lastTouchDist = dist;
    }
}

function onTouchEnd(): void {
    lastTouchDist = null;
    endPan();
}

// --- Size + first fit ---------------------------------------------------------------

let resizeObserver: ResizeObserver | null = null;
const listeners = new AbortController();

function measure(): void {
    const el = viewport.value;
    if (el) setViewportSize(el.clientWidth, el.clientHeight);
}

// Fit a goal the first time it is shown (after the first sync and once the size is known).
watch(
    () => [state.ui.ready, state.ui.viewportSize.width, state.ui.viewportSize.height, activeTab.value.id] as const,
    ([ready, width]) => {
        if (ready && width > 0) ensureViewInitialized();
    },
);

onMounted(() => {
    const el = viewport.value;
    if (!el) return;
    measure();
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    const { signal } = listeners;
    el.addEventListener('wheel', onWheel, { passive: false, signal });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        el.addEventListener(type, onGesture, { passive: false, signal });
    }
    el.addEventListener('touchstart', onTouchStart, { passive: true, signal });
    el.addEventListener('touchmove', onTouchMove, { passive: false, signal });
    el.addEventListener('touchend', onTouchEnd, { signal });
    el.addEventListener('touchcancel', onTouchEnd, { signal });
    window.addEventListener('mousemove', onWindowMouseMove, { signal });
    window.addEventListener('mouseup', onWindowMouseUp, { signal });
    window.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener('keyup', onKeyUp, { signal });
    window.addEventListener('blur', resetNavigation, { signal });
    if (state.ui.ready && state.ui.viewportSize.width > 0) ensureViewInitialized();
});

onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    listeners.abort();
    resetNavigation();
});

const controlButton = 'p-2 w-auto h-auto rounded-xl text-muted hover:text-ink';
</script>

<template>
  <main
    id="viewport" ref="viewport" class="fixed inset-0 w-full h-full overflow-hidden"
    :class="{ 'is-wiring': state.ui.wire?.moved, 'pan-mode': spaceHeld || state.ui.panning, 'is-panning': state.ui.panning, 'no-grid-dots': state.ui.hideGridDots }"
    @mousedown="onMouseDown" @scroll="onScroll"
  >
    <div id="world" class="relative w-0 h-0" :style="{ transform: worldTransform }">
      <svg
        id="connectors-svg"
        class="absolute top-0 left-0 pointer-events-none overflow-visible"
        :width="state.ui.ready ? activeLayout.width : 0"
        :height="state.ui.ready ? activeLayout.height : 0"
        aria-hidden="true"
      >
        <template v-if="state.ui.ready">
          <!-- The wide clear line under each wire makes it easy to grab. -->
          <g
            v-for="connector in activeLayout.connectors"
            :key="connector.key"
            class="wire"
            :class="{ 'wire-loose': state.ui.wire?.moved && state.ui.wire.from === connector.childId }"
          >
            <path v-if="canEdit" :data-wire="connector.childId" class="wire-grip" :d="connector.d" @mousedown.left.prevent @pointerdown="startWire($event, connector.childId)" />
            <path class="wire-line" :d="connector.d" :stroke="connector.stroke" />
          </g>
        </template>
      </svg>
      <div id="nodes-layer" class="absolute top-0 left-0 pointer-events-none">
        <template v-if="state.ui.ready">
          <NodeCard v-for="item in activeLayout.nodes" :key="item.node.id" :node-id="item.node.id" />
        </template>
      </div>
      <!-- Above the cards, so the end in your hand is always in sight. -->
      <svg v-if="looseWire" class="absolute top-0 left-0 z-[1000] w-px h-px pointer-events-none overflow-visible" aria-hidden="true">
        <path data-loose-wire class="wire-line wire-dragged" :d="looseWire" />
      </svg>
    </div>

    <!-- Zoom controls and the chat (bottom right) -->
    <div
      data-map-controls
      class="fixed bottom-4 right-4 z-20 flex items-center gap-1 bg-card/95 backdrop-blur-md border border-line shadow-sm rounded-2xl p-1.5"
    >
      <Button id="btn-zoom-out" text severity="secondary" aria-label="Zoom out" title="Zoom out" :class="controlButton" @click="zoomOut()">
        <template #icon><ZoomOut class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <span id="zoom-label" class="px-2 text-xs font-mono font-semibold text-ink min-w-[46px] text-center">{{ zoomLabel }}</span>
      <Button id="btn-zoom-in" text severity="secondary" aria-label="Zoom in" title="Zoom in" :class="controlButton" @click="zoomIn()">
        <template #icon><ZoomIn class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <div class="h-4 w-px bg-line mx-0.5" />
      <Button
        id="btn-center"
        text
        severity="secondary"
        aria-label="Fit goal map"
        title="Center and fit goal map"
        class="p-2 w-auto h-auto rounded-xl text-muted hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/60"
        @click="centerTree(true)"
      >
        <template #icon><Maximize2 class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <div class="h-4 w-px bg-line mx-0.5" />
      <Button
        id="btn-chat"
        text
        severity="secondary"
        aria-label="Chat"
        title="Chat"
        aria-controls="chat-history"
        :aria-expanded="chat.open"
        :class="chat.open ? 'p-2 w-auto h-auto rounded-xl text-emerald-600 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60' : controlButton"
        @click="toggleChat()"
      >
        <template #icon><MessageCircle class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
    </div>
  </main>
</template>
