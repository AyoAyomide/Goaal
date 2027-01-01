<!--
  The overview (#overview): the folders and goals of the open place, with a small picture of each goal map, and a dock to go
  to another place. A click opens a folder or a goal. A place is a link, so it can open in a new tab too.
  It covers the map, which stays as it was. The header shows only its buttons then (AppHeader.vue).
-->
<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Menu from 'primevue/menu';
import type { MenuItem } from 'primevue/menuitem';
import { ArrowLeft, Ellipsis, FolderPlus, LogIn, Plus, Users } from '@lucide/vue';
import { access, canEdit, canOnlyAdd } from '../../app/access.ts';
import { waiting } from '../../app/copies.ts';
import type { AppTab } from '../../app/model.ts';
import { isOverviewShown, overviewFolder } from '../../app/overview.ts';
import { askLeave, askPlace, openPlace, openPlaceById, placeName, places, readPlaces } from '../../app/places.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import {
    askFolder, cancelRenameTab, commitRenameTab, dropFolder, dropTab, goalGroups, openDialog, putInFolder, selectTab, showOverview, startRenameTab, state,
} from '../../app/store.ts';
import { person, placeUrl } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';
import EmptyPlace from './EmptyPlace.vue';
import FolderArt from './FolderArt.vue';
import GoalMenu from './GoalMenu.vue';
import GoalPreview from './GoalPreview.vue';
import PlaceMark from './PlaceMark.vue';

const AddOnly = defineAsyncComponent(() => import('./AddOnly.vue'));

const page = ref<HTMLElement | null>(null);
const heading = ref<HTMLElement | null>(null);
const goalMenu = ref<InstanceType<typeof GoalMenu> | null>(null);

const name = computed(() => placeName(openPlace.value) || '…');
const list = computed(() => person && places.list.length ? places.list : [openPlace.value]);
const folders = computed(() => overviewFolder.value ? [] : goalGroups.value.flatMap(({ folder, tabs }) => folder ? [{ folder, tabs }] : []));
const goals = computed(() => goalGroups.value.find(({ folder }) => (folder?.id ?? null) === (overviewFolder.value?.id ?? null))?.tabs ?? []);

watch(isOverviewShown, shown => { if (shown && person) void readPlaces(); }, { immediate: true });

// The card that was clicked is gone then, so the focus goes to the name of what is open now.
function openFolder(id: string | null): void {
    showOverview(id);
    void nextTick(() => {
        page.value?.scrollTo({ top: 0 });
        heading.value?.focus();
    });
}

// A click with a key, or with the middle button, opens a new tab as for any link.
function openOther(event: MouseEvent, id: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (id !== openPlace.value.id) return void openPlaceById(id);
    openFolder(null);
}

// ---------------------------------------------------------------- the menu of the workspace

const placeMenu = ref<InstanceType<typeof Menu> | null>(null);
const placeItems = computed<MenuItem[]>(() => access.owner ? [
    { label: t('places.rename'), command: () => askPlace('rename') },
    { label: t('places.delete'), command: () => askPlace('delete') },
] : [{ label: t('places.leave'), command: () => askLeave() }]);

// ---------------------------------------------------------------- rename a goal on its card

const card = (tabId: string): HTMLElement | null => page.value?.querySelector<HTMLElement>(`[data-goal="${CSS.escape(tabId)}"]`) ?? null;
const focusCard = (tabId: string): void => { void nextTick(() => card(tabId)?.querySelector<HTMLElement>('[data-open-goal]')?.focus()); };

function rename(tabId: string): void {
    startRenameTab(tabId);
    void nextTick(() => card(tabId)?.querySelector('input')?.select());
}

function commitRename(tabId: string, event: Event): void {
    // Enter and Escape already ended it. The blur that follows must not do it again.
    if (state.ui.editingTabId === tabId) commitRenameTab(tabId, (event.target as HTMLInputElement).value);
}

function onRenameKeydown(event: KeyboardEvent, tabId: string): void {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Enter') commitRename(tabId, event);
    else cancelRenameTab();
    focusCard(tabId);
}

// ---------------------------------------------------------------- drag to reorder, and in or out of a folder

const dragged = ref<{ kind: 'goal' | 'folder'; id: string } | null>(null);
const dropMarker = ref<{ id: string; at: 'before' | 'after' | 'in' } | null>(null);

function onDragStart(event: DragEvent, kind: 'goal' | 'folder', id: string): void {
    if (!canEdit.value || state.ui.editingTabId === id) { event.preventDefault(); return; }
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
    }
    // Later: a change of the page right now would end the drag.
    setTimeout(() => { dragged.value = { kind, id }; });
}

function onDragEnd(): void {
    setTimeout(() => { dragged.value = null; });
    dropMarker.value = null;
}

// `id` is a folder, a goal, or '' for the place itself: out of the folder.
function onDragOver(event: DragEvent, kind: 'goal' | 'folder' | 'place', id: string): void {
    const from = dragged.value;
    if (!from || from.id === id || (from.kind === 'folder' && kind !== 'folder')) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const isRight = event.clientX > rect.left + rect.width / 2;
    const isAfter = isRight !== (document.documentElement.dir === 'rtl');
    dropMarker.value = { id, at: kind === 'place' || from.kind !== kind ? 'in' : isAfter ? 'after' : 'before' };
}

function onDragLeave(event: DragEvent, id: string): void {
    if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null) && dropMarker.value?.id === id) dropMarker.value = null;
}

function onDrop(event: DragEvent, id: string): void {
    const from = dragged.value;
    const at = dropMarker.value?.id === id ? dropMarker.value.at : null;
    dragged.value = null;
    dropMarker.value = null;
    if (!from || !at) return;
    event.preventDefault();
    if (at === 'in') putInFolder(from.id, id || null);
    else if (from.kind === 'folder') dropFolder(from.id, id, at === 'after');
    else dropTab(from.id, id, at === 'after');
}

function dropClasses(id: string): Record<string, boolean> {
    const at = dropMarker.value?.id === id ? dropMarker.value.at : '';
    return { 'is-dragging': dragged.value?.id === id, 'drop-before': at === 'before', 'drop-after': at === 'after', 'drop-in': at === 'in' };
}

const progressOf = (tab: AppTab): number => tab.tree._progress ?? 0;

// On a phone the dock can be wider than the screen.
const dock = ref<HTMLElement | null>(null);
watch([dock, () => openPlace.value.id, list], () => {
    void nextTick(() => dock.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
});
</script>

<template>
  <main v-if="isOverviewShown" id="overview" ref="page" class="overview fixed inset-0 z-20 overflow-y-auto bg-canvas">
    <section class="mx-auto max-w-[76rem] px-4 pb-36 pt-20 sm:px-8 sm:pt-24" aria-labelledby="overview-title">
      <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div class="min-w-0 max-w-full">
          <button
            v-if="overviewFolder"
            id="overview-up"
            type="button"
            class="overview-up"
            :class="dropClasses('')"
            @click="openFolder(null)"
            @dragover="onDragOver($event, 'place', '')"
            @dragleave="onDragLeave($event, '')"
            @drop="onDrop($event, '')"
          >
            <ArrowLeft class="h-3.5 w-3.5 shrink-0 rtl:-scale-x-100" aria-hidden="true" /><span class="truncate">{{ name }}</span>
          </button>
          <div class="flex items-center gap-1.5">
            <h2 id="overview-title" ref="heading" tabindex="-1" class="overview-title" :title="overviewFolder?.name ?? name">{{ overviewFolder?.name ?? name }}</h2>
            <template v-if="!places.isDrafts && !access.gone && !overviewFolder">
              <button id="btn-place-menu" type="button" class="overview-more" aria-haspopup="menu" :aria-label="t('overview.menu', { name })" :title="t('overview.menu', { name })" @click="placeMenu?.toggle($event)">
                <Ellipsis class="h-5 w-5" aria-hidden="true" />
              </button>
              <Menu ref="placeMenu" :model="placeItems" popup class="goal-menu text-xs" />
            </template>
            <button
              v-if="overviewFolder && canEdit"
              type="button"
              class="overview-more"
              :data-folder-menu="overviewFolder.id"
              aria-haspopup="menu"
              :aria-label="t('folder.menu', { name: overviewFolder.name })"
              :title="t('folder.menu', { name: overviewFolder.name })"
              @click="goalMenu?.open($event, { folder: overviewFolder })"
            >
              <Ellipsis class="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <button v-if="!places.isDrafts && !access.gone && !overviewFolder" id="btn-people" type="button" class="overview-action" aria-haspopup="dialog" :aria-label="`${t('people.menu')}: ${openPlace.people}`" :title="t('people.menu')" @click="openDialog('people')">
            <Users class="h-4 w-4" aria-hidden="true" /><span class="tabular-nums">{{ openPlace.people }}</span>
          </button>
          <button v-if="canEdit && state.workspace.folders && !overviewFolder" id="btn-new-folder" type="button" class="overview-action" aria-haspopup="dialog" :aria-label="t('folder.new')" :title="t('folder.new')" @click="askFolder({})">
            <FolderPlus class="h-4 w-4" aria-hidden="true" />
          </button>
          <button v-if="canEdit && (goals.length || folders.length)" id="overview-new-goal" type="button" class="overview-action is-main" aria-haspopup="dialog" @click="openDialog('templates')">
            <Plus class="h-4 w-4" aria-hidden="true" /><span>{{ t('header.newGoal') }}</span>
          </button>
        </div>
      </div>

      <AddOnly v-if="canOnlyAdd" class="mt-10" />
      <!-- Before the goals are there, the page only has a sample. -->
      <template v-else-if="state.ui.ready">
        <template v-if="folders.length">
          <h3 class="sr-only">{{ t('overview.folders') }}</h3>
          <ul id="overview-folders" class="overview-grid">
            <li
              v-for="({ folder, tabs }, index) in folders"
              :key="folder.id"
              :data-folder="folder.id"
              class="overview-item"
              :class="dropClasses(folder.id)"
              :style="{ '--nth': Math.min(index, 8) }"
              :draggable="canEdit"
              @contextmenu="goalMenu?.open($event, { folder }, ($event.currentTarget as HTMLElement).querySelector('button')!)"
              @dragstart="onDragStart($event, 'folder', folder.id)"
              @dragend="onDragEnd"
              @dragover="onDragOver($event, 'folder', folder.id)"
              @dragleave="onDragLeave($event, folder.id)"
              @drop="onDrop($event, folder.id)"
            >
              <FolderArt :goals="tabs" :count="tabs.length" />
              <button type="button" data-open-folder class="overview-open truncate" :title="folder.name" :aria-label="t('folder.goals', { name: folder.name, count: tabs.length })" @click="openFolder(folder.id)">{{ folder.name }}</button>
              <button
                v-if="canEdit"
                type="button"
                class="overview-more is-on-item"
                :data-folder-menu="folder.id"
                aria-haspopup="menu"
                :aria-label="t('folder.menu', { name: folder.name })"
                :title="t('folder.menu', { name: folder.name })"
                @click="goalMenu?.open($event, { folder })"
              >
                <Ellipsis class="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </template>
        <template v-if="goals.length">
          <h3 class="sr-only">{{ t('header.goals') }}</h3>
          <ul id="overview-goals" class="overview-grid">
            <li
              v-for="(tab, index) in goals"
              :key="tab.id"
              :data-goal="tab.id"
              class="overview-item"
              :class="dropClasses(tab.id)"
              :style="{ '--nth': Math.min(folders.length + index, 8) }"
              :draggable="canEdit && state.ui.editingTabId !== tab.id"
              @contextmenu="state.ui.editingTabId !== tab.id && goalMenu?.open($event, { tab }, ($event.currentTarget as HTMLElement).querySelector('button')!)"
              @dragstart="onDragStart($event, 'goal', tab.id)"
              @dragend="onDragEnd"
              @dragover="onDragOver($event, 'goal', tab.id)"
              @dragleave="onDragLeave($event, tab.id)"
              @drop="onDrop($event, tab.id)"
            >
              <div class="overview-paper"><GoalPreview :tree="tab.tree" /></div>
              <div class="flex items-center gap-2">
                <input
                  v-if="state.ui.editingTabId === tab.id"
                  type="text"
                  :aria-label="t('goal.rename')"
                  :value="tab.tree.title"
                  class="overview-rename"
                  @keydown="onRenameKeydown($event, tab.id)"
                  @blur="commitRename(tab.id, $event)"
                >
                <button v-else type="button" data-open-goal class="overview-open min-w-0 flex-1 truncate" :title="tab.tree.title" @click="selectTab(tab.id)">{{ tab.tree.title }}</button>
                <span v-if="progressOf(tab)" class="overview-progress" :class="progressOf(tab) === 100 && 'is-done'">
                  <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="6" pathLength="100" :stroke-dasharray="`${progressOf(tab)} 100`" /></svg>
                  <span class="max-sm:hidden" aria-hidden="true">{{ progressOf(tab) }}%</span>
                  <span class="sr-only">{{ t('header.complete', { progress: progressOf(tab) }) }}</span>
                </span>
              </div>
              <button
                v-if="canEdit"
                type="button"
                class="overview-more is-on-item"
                :data-goal-menu="tab.id"
                aria-haspopup="menu"
                :aria-label="t('goal.menu', { title: tab.tree.title })"
                :title="t('goal.menu', { title: tab.tree.title })"
                @click="goalMenu?.open($event, { tab })"
              >
                <Ellipsis class="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </template>
        <EmptyPlace v-else-if="!folders.length" :in-folder="Boolean(overviewFolder)" class="mt-[14vh]" />
      </template>
    </section>

    <nav class="overview-dock" :aria-label="t('places.list')">
      <ul id="places" ref="dock" class="no-scrollbar" :class="!person && 'shrink-0'">
        <li v-for="place in list" :key="place.id">
          <a
            :href="placeUrl(place.id)"
            :data-place="place.id"
            :aria-current="place.id === openPlace.id ? 'true' : undefined"
            class="dock-place"
            :title="place.kind === 'drafts' ? t('places.draftsNote') : place.people > 1 ? t('places.people', { count: place.people }) : undefined"
            @click="openOther($event, place.id)"
          >
            <PlaceMark :place="place" />
            <span class="max-w-[9rem] truncate">{{ placeName(place) }}</span>
            <span v-if="waiting.ids.includes(place.id)" class="dock-unsaved" :title="t('places.unsaved')"><span class="sr-only">{{ t('places.unsaved') }}</span></span>
          </a>
        </li>
      </ul>
      <button v-if="person" id="btn-new-place" type="button" class="dock-new" aria-haspopup="dialog" :aria-label="t('places.new')" :title="t('places.new')" @click="askPlace('new')">
        <Plus class="h-4 w-4" aria-hidden="true" />
      </button>
      <div v-else class="flex min-w-0 items-center gap-3 pe-0.5 ps-2 text-xs leading-snug text-muted">
        <span id="places-sign-in-note" class="min-w-0">{{ t('places.signIn') }}</span>
        <button v-if="canSignIn" id="btn-places-sign-in" type="button" class="overview-action is-main" @click="openSignIn()">
          <LogIn class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('signIn.title') }}</span>
        </button>
      </div>
    </nav>
    <GoalMenu ref="goalMenu" @rename="rename" />
  </main>
</template>

<style>
:root { --preview-canvas: #F1F2EC; }
:root.dark { --preview-canvas: #12141B; }
.overview-title { min-width: 0; overflow: hidden; padding-block: 2px; text-overflow: ellipsis; white-space: nowrap; outline: none; font: 600 clamp(1.75rem, 3.4vw, 2.5rem)/1.15 var(--font-display); letter-spacing: var(--tracking-display); color: var(--ink-primary); }
.overview-up { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; height: 30px; margin: 0 0 6px -10px; padding: 0 12px 0 10px; border-radius: 999px; font-size: 13px; font-weight: 500; color: var(--ink-muted); transition: background var(--duration-fast), color var(--duration-fast); }
[dir="rtl"] .overview-up { margin: 0 -10px 6px 0; }
.overview-up:hover { background: var(--surface-subtle); color: var(--ink-primary); }
.overview-up.drop-in { background: var(--goaal-indigo-soft); color: var(--accent-primary); box-shadow: 0 0 0 2px var(--accent-primary); }

/* Round buttons: quiet ones, and one that stands out. */
.overview-action { display: inline-flex; align-items: center; justify-content: center; gap: 7px; flex-shrink: 0; min-width: 40px; height: 40px; padding: 0 12px; border-radius: 999px; font-size: 13px; font-weight: 500; color: var(--ink-primary); background: var(--surface-subtle); transition: background var(--duration-fast), transform var(--duration-fast); }
.overview-action:hover { background: color-mix(in srgb, var(--surface-subtle) 88%, var(--ink-primary)); }
.overview-action:active { transform: scale(.97); }
.overview-action.is-main { padding: 0 18px 0 14px; font-weight: 600; color: var(--surface-canvas); background: var(--ink-primary); }
.overview-action.is-main:hover { background: color-mix(in srgb, var(--ink-primary) 86%, var(--surface-canvas)); }
.overview-dock .overview-action { height: 34px; }

.overview-grid { display: grid; gap: 2rem 1.5rem; margin-top: 2.5rem; grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr)); }
@media (max-width: 639px) { .overview-grid { gap: 1.5rem 1rem; margin-top: 2rem; grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.overview-item { position: relative; display: flex; flex-direction: column; gap: 12px; min-width: 0; border-radius: 18px; animation: overview-in var(--duration-slow) var(--ease-out) backwards; animation-delay: calc(var(--nth, 0) * 32ms); }
@keyframes overview-in { from { opacity: 0; transform: translateY(14px); } }
.overview-item.is-dragging { opacity: .4; }
.overview-item.drop-before::before, .overview-item.drop-after::before { content: ''; position: absolute; z-index: 2; inset-block: 0; width: 3px; border-radius: 3px; background: var(--accent-primary); }
.overview-item.drop-before::before { inset-inline-start: -.85rem; }
.overview-item.drop-after::before { inset-inline-end: -.85rem; }

/* A goal: its map on paper. */
.overview-paper { aspect-ratio: 16 / 11; overflow: hidden; border-radius: 16px; background: radial-gradient(circle, var(--dot-grid-color) .7px, transparent 1px) 0 0 / 14px 14px, var(--preview-canvas); box-shadow: 0 0 0 1px var(--border-subtle); transition: transform var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out); }
.overview-paper .goal-preview { transition: transform var(--duration-slow) var(--ease-out); }
@media (hover: hover) {
    .overview-item:hover .overview-paper { transform: translateY(-4px); box-shadow: 0 0 0 1px var(--border-strong), 0 22px 36px -20px rgba(8, 20, 14, .45); }
    .overview-item:hover .overview-paper .goal-preview { transform: scale(1.05); }
}

/* The whole item opens, except its menu. */
.overview-open { display: block; max-width: 100%; padding-inline: 2px; text-align: start; font-size: 14px; font-weight: 500; line-height: 1.4; color: var(--ink-primary); }
.overview-open::after { content: ''; position: absolute; inset: 0; border-radius: 18px; }
.overview-open:focus-visible { outline: none; }
.overview-open:focus-visible::after { outline: 2px solid var(--accent-primary); outline-offset: 4px; }
.overview-rename { position: relative; z-index: 1; min-width: 0; flex: 1; margin: -4px 0; padding: 4px 8px; border-radius: 8px; font-size: 14px; font-weight: 500; color: var(--ink-primary); background: var(--surface-subtle); outline: 2px solid var(--accent-primary); }
.overview-progress { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--ink-muted); }
.overview-progress svg { width: 14px; height: 14px; transform: rotate(-90deg); fill: none; stroke: var(--ink-primary); stroke-width: 2.5; }
.overview-progress circle:first-child { opacity: .14; }
.overview-progress circle:last-child { stroke: var(--state-working-bar); stroke-linecap: round; }
.overview-progress.is-done circle:last-child { stroke: var(--state-done-bar); }

.overview-more { display: flex; align-items: center; justify-content: center; flex-shrink: 0; width: 34px; height: 34px; border-radius: 999px; color: var(--ink-muted); transition: background var(--duration-fast), color var(--duration-fast), opacity var(--duration-fast); }
.overview-more:hover, .overview-more[aria-expanded="true"] { background: var(--surface-subtle); color: var(--ink-primary); }
.overview-more.is-on-item { position: absolute; z-index: 1; top: 8px; inset-inline-end: 8px; width: 30px; height: 30px; color: var(--ink-primary); background: color-mix(in srgb, var(--surface-card) 82%, transparent); backdrop-filter: blur(10px); box-shadow: 0 0 0 1px var(--border-subtle); }
.overview-more.is-on-item:hover { background: var(--surface-card); }
/* On a touch screen it is next to the name, and not on the picture. */
@media (hover: none) {
    .overview-more.is-on-item { top: auto; bottom: -5px; inset-inline-end: -6px; background: none; backdrop-filter: none; box-shadow: none; color: var(--ink-muted); }
    .overview-item:has(.is-on-item) > .overview-open, .overview-item:has(.is-on-item) > .overview-paper + div { padding-inline-end: 26px; }
}
/* With a mouse, it shows when someone points at the item. */
@media (hover: hover) {
    .overview-more.is-on-item { opacity: 0; }
    .overview-item:hover .overview-more.is-on-item, .overview-item:focus-within .overview-more.is-on-item { opacity: 1; }
}

.overview-dock { width: max-content; position: fixed; z-index: 2; left: 50%; bottom: calc(1.25rem + env(safe-area-inset-bottom)); display: flex; align-items: center; gap: 4px; max-width: calc(100vw - 1.5rem); padding: 6px; border-radius: 999px; transform: translateX(-50%); background: color-mix(in srgb, var(--surface-card) 78%, transparent); backdrop-filter: blur(24px) saturate(1.5); box-shadow: 0 0 0 1px var(--border-subtle), 0 1px 0 rgba(255, 255, 255, .08) inset, 0 20px 44px -14px rgba(8, 14, 11, .38); }
#places { display: flex; gap: 2px; min-width: 0; overflow-x: auto; border-radius: 999px; }
#places li { flex-shrink: 0; }
.dock-place { position: relative; display: flex; align-items: center; gap: 9px; height: 40px; padding: 0 16px 0 8px; border-radius: 999px; font-size: 13px; font-weight: 500; white-space: nowrap; color: var(--ink-muted); transition: background var(--duration-fast), color var(--duration-fast); }
[dir="rtl"] .dock-place { padding: 0 8px 0 16px; }
.dock-place:hover { color: var(--ink-primary); }
.dock-place[aria-current="true"] { color: var(--ink-primary); background: color-mix(in srgb, var(--ink-primary) 10%, transparent); }
.dock-unsaved { width: 7px; height: 7px; border-radius: 50%; background: var(--state-working-bar); }
.dock-new { display: flex; align-items: center; justify-content: center; flex-shrink: 0; width: 40px; height: 40px; border-radius: 50%; color: var(--ink-muted); transition: background var(--duration-fast), color var(--duration-fast); }
.dock-new:hover { color: var(--ink-primary); background: color-mix(in srgb, var(--ink-primary) 8%, transparent); }
.overview-up:focus-visible, .overview-action:focus-visible, .overview-more:focus-visible, .dock-place:focus-visible, .dock-new:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
#places .dock-place:focus-visible { outline-offset: -2px; }
@media (prefers-reduced-motion: reduce) {
    .overview-item { animation: none; }
    .overview-item *, .overview-action { transition: none !important; }
    .overview-item:hover .overview-paper, .overview-item:hover .goal-preview, .overview-item:hover .folder-front { transform: none !important; }
}
</style>
