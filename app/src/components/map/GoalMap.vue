<!--
  The goal map canvas (legacy #viewport): dotted grid, a transformed #world holding the SVG
  connectors and the cards, pan (mouse / one finger), wheel + pinch zoom, the chat button and the zoom bar.
  Editors stay open while panning or zooming; Escape (handled in App.vue) closes them all.
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Button from 'primevue/button';
import { Maximize2, MessageCircle, ZoomIn, ZoomOut } from '@lucide/vue';
import {
    activeLayout, activeTab, centerTree, endPan, ensureViewInitialized, movePan, panBy,
    setViewportSize, setZoom, startPan, state, worldTransform, zoomIn, zoomLabel, zoomOut,
} from '../../app/store.ts';
import { chat, toggleChat } from '../../app/chat.ts';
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

function onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    if (closestIn(e.target, '[data-node-card], [data-map-controls]')) return;
    startPan(e.clientX, e.clientY);
}

function onWindowMouseMove(e: MouseEvent): void {
    if (state.ui.panning) movePan(e.clientX, e.clientY);
}

function onWindowMouseUp(): void {
    endPan();
}

// Browsers scroll even a clipped box to keep the cursor in view while typing in a card near the
// edge. Turn that into a pan, or the map jumps back when the field closes and clicks miss.
function onScroll(): void {
    const el = viewport.value;
    if (!el || (!el.scrollLeft && !el.scrollTop)) return;
    panBy(-el.scrollLeft, -el.scrollTop);
    el.scrollTo(0, 0);
}

// --- Wheel zoom ----------------------------------------------------------------

function onWheel(e: WheelEvent): void {
    // Let long task text scroll inside its editor instead of zooming the map.
    if (closestIn(e.target, '[data-node-details]')) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom(activeTab.value.viewport.scale * factor, localPoint(e.clientX, e.clientY));
}

// --- Touch: one-finger pan, two-finger pinch -------------------------------------

let lastTouchDist: number | null = null;

function touchDistance(touches: TouchList): number {
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

function onTouchStart(e: TouchEvent): void {
    if (closestIn(e.target, '[data-node-card], [data-map-controls]')) return;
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
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    if (state.ui.ready && state.ui.viewportSize.width > 0) ensureViewInitialized();
});

onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    const el = viewport.value;
    if (el) {
        el.removeEventListener('wheel', onWheel);
        el.removeEventListener('touchstart', onTouchStart);
        el.removeEventListener('touchmove', onTouchMove);
        el.removeEventListener('touchend', onTouchEnd);
        el.removeEventListener('touchcancel', onTouchEnd);
    }
    window.removeEventListener('mousemove', onWindowMouseMove);
    window.removeEventListener('mouseup', onWindowMouseUp);
});

const controlButton = 'p-2 w-auto h-auto rounded-xl text-slate-600 dark:text-neutral-300 hover:text-slate-900 dark:hover:text-neutral-100';
</script>

<template>
  <main id="viewport" ref="viewport" class="fixed inset-0 w-full h-full overflow-hidden" @mousedown="onMouseDown" @scroll="onScroll">
    <div id="world" class="relative w-0 h-0" :style="{ transform: worldTransform }">
      <svg
        id="connectors-svg"
        class="absolute top-0 left-0 pointer-events-none overflow-visible"
        :width="state.ui.ready ? activeLayout.width : 0"
        :height="state.ui.ready ? activeLayout.height : 0"
        aria-hidden="true"
      >
        <template v-if="state.ui.ready">
          <path
            v-for="connector in activeLayout.connectors"
            :key="connector.key"
            :d="connector.d"
            fill="none"
            :stroke="connector.stroke"
            stroke-width="2"
            stroke-linecap="round"
          />
        </template>
      </svg>
      <div id="nodes-layer" class="absolute top-0 left-0 pointer-events-none">
        <template v-if="state.ui.ready">
          <NodeCard v-for="item in activeLayout.nodes" :key="item.node.id" :node-id="item.node.id" />
        </template>
      </div>
    </div>

    <!-- Zoom controls and chat history (bottom right) -->
    <div
      data-map-controls
      class="fixed bottom-4 right-4 z-20 flex items-center gap-1 bg-white/95 dark:bg-neutral-900/95 backdrop-blur-md border border-slate-200/80 dark:border-neutral-700/80 shadow-sm rounded-2xl p-1.5"
    >
      <Button id="btn-zoom-out" text severity="secondary" aria-label="Zoom out" title="Zoom out" :class="controlButton" @click="zoomOut()">
        <template #icon><ZoomOut class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <span id="zoom-label" class="px-2 text-xs font-mono font-semibold text-slate-700 dark:text-neutral-200 min-w-[46px] text-center">{{ zoomLabel }}</span>
      <Button id="btn-zoom-in" text severity="secondary" aria-label="Zoom in" title="Zoom in" :class="controlButton" @click="zoomIn()">
        <template #icon><ZoomIn class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <div class="h-4 w-px bg-slate-200 dark:bg-neutral-700 mx-0.5" />
      <Button
        id="btn-center"
        text
        severity="secondary"
        aria-label="Fit goal map"
        title="Center and fit goal map"
        class="p-2 w-auto h-auto rounded-xl text-slate-600 dark:text-neutral-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/80"
        @click="centerTree(true)"
      >
        <template #icon><Maximize2 class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
      <div class="h-4 w-px bg-slate-200 dark:bg-neutral-700 mx-0.5" />
      <Button
        id="btn-chat"
        text
        severity="secondary"
        aria-label="Chat history"
        title="Chat history"
        aria-controls="chat-history"
        :aria-expanded="chat.open"
        :class="chat.open ? 'p-2 w-auto h-auto rounded-xl text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/80' : controlButton"
        @click="toggleChat()"
      >
        <template #icon><MessageCircle class="w-4 h-4" aria-hidden="true" /></template>
      </Button>
    </div>
  </main>
</template>
