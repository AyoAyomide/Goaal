<!--
  The overview (#overview), like a file manager: Drafts and the workspaces on one side, and the folders and goals of the open
  place on the other. A click opens a folder or a goal, and the path above leads back. A place is a link, so it can open in
  a new tab too. It covers the map, which stays as it was.
-->
<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import Menu from 'primevue/menu';
import type { MenuItem } from 'primevue/menuitem';
import { EllipsisVertical, Folder as FolderIcon, FolderPlus, Layers, LogIn, Plus, SquarePen, Users } from '@lucide/vue';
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
import GoalMenu from './GoalMenu.vue';

const AddOnly = defineAsyncComponent(() => import('./AddOnly.vue'));

const page = ref<HTMLElement | null>(null);
const heading = ref<HTMLElement | null>(null);
const goalMenu = ref<InstanceType<typeof GoalMenu> | null>(null);

const name = computed(() => placeName(openPlace.value) || '…');
const list = computed(() => person && places.list.length ? places.list : [openPlace.value]);
const folders = computed(() => overviewFolder.value ? [] : goalGroups.value.flatMap(({ folder, tabs }) => folder ? [{ folder, count: tabs.length }] : []));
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
</script>

<template>
  <main v-if="isOverviewShown" id="overview" ref="page" class="fixed inset-0 z-20 overflow-y-auto bg-canvas px-4 pb-16 pt-36 sm:px-6">
    <div class="mx-auto flex max-w-6xl flex-col gap-5 sm:flex-row sm:gap-8">
      <nav class="shrink-0 text-xs sm:w-48" :aria-label="t('places.list')">
        <ul id="places" class="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 sm:mx-0 sm:flex-col sm:px-0">
          <li v-for="place in list" :key="place.id" class="shrink-0">
            <a
              :href="placeUrl(place.id)"
              :data-place="place.id"
              :aria-current="place.id === openPlace.id ? 'true' : undefined"
              class="overview-place"
              @click="openOther($event, place.id)"
            >
              <component :is="place.kind === 'drafts' ? SquarePen : Layers" class="h-4 w-4 shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1">
                <span class="block max-w-[10rem] truncate font-medium sm:max-w-none" :title="placeName(place)">{{ placeName(place) }}</span>
                <span v-if="waiting.ids.includes(place.id)" class="block text-[11px] text-amber-700 dark:text-amber-300">{{ t('places.unsaved') }}</span>
                <span v-else-if="place.kind === 'drafts'" class="block text-[11px] text-muted">{{ t('places.draftsNote') }}</span>
                <span v-else-if="place.people > 1" class="block text-[11px] text-muted">{{ t('places.people', { count: place.people }) }}</span>
              </span>
            </a>
          </li>
          <li v-if="person" class="shrink-0">
            <button id="btn-new-place" type="button" class="overview-place text-muted" aria-haspopup="dialog" @click="askPlace('new')">
              <Plus class="h-4 w-4 shrink-0" aria-hidden="true" /><span>{{ t('places.new') }}</span>
            </button>
          </li>
        </ul>
        <div v-if="!person" class="mt-3 text-muted sm:px-3">
          <p id="places-sign-in-note">{{ t('places.signIn') }}</p>
          <Button v-if="canSignIn" id="btn-places-sign-in" type="button" size="small" class="mt-2" @click="openSignIn()">
            <LogIn class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('signIn.title') }}</span>
          </Button>
        </div>
      </nav>

      <section class="min-w-0 flex-1" aria-labelledby="overview-title">
        <div class="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div class="flex min-w-0 max-w-full items-center gap-1 text-lg font-semibold text-ink">
            <template v-if="overviewFolder">
              <button
                id="overview-up"
                type="button"
                class="overview-up min-w-0 truncate text-muted"
                :class="dropClasses('')"
                @click="openFolder(null)"
                @dragover="onDragOver($event, 'place', '')"
                @dragleave="onDragLeave($event, '')"
                @drop="onDrop($event, '')"
              >{{ name }}</button>
              <span class="me-1 shrink-0 font-normal text-muted" aria-hidden="true">/</span>
            </template>
            <h2 id="overview-title" ref="heading" tabindex="-1" class="min-w-0 truncate outline-none" :title="overviewFolder?.name ?? name">{{ overviewFolder?.name ?? name }}</h2>
            <template v-if="!places.isDrafts && !access.gone && !overviewFolder">
              <button id="btn-place-menu" type="button" class="overview-more" aria-haspopup="menu" :aria-label="t('overview.menu', { name })" :title="t('overview.menu', { name })" @click="placeMenu?.toggle($event)">
                <EllipsisVertical class="h-4 w-4" aria-hidden="true" />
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
              <EllipsisVertical class="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div class="overview-actions flex flex-wrap items-center gap-1.5">
            <Button v-if="canEdit" id="overview-new-goal" type="button" size="small" @click="openDialog('templates')">
              <Plus class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('header.newGoal') }}</span>
            </Button>
            <Button v-if="canEdit && state.workspace.folders && !overviewFolder" id="btn-new-folder" type="button" size="small" severity="secondary" outlined aria-haspopup="dialog" @click="askFolder({})">
              <FolderPlus class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('folder.new') }}</span>
            </Button>
            <Button v-if="!places.isDrafts && !access.gone && !overviewFolder" id="btn-people" type="button" size="small" severity="secondary" outlined aria-haspopup="dialog" @click="openDialog('people')">
              <Users class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('people.menu') }}</span>
            </Button>
          </div>
        </div>

        <AddOnly v-if="canOnlyAdd" class="mt-8" />
        <!-- Before the goals are there, the page only has a sample. -->
        <template v-else-if="state.ui.ready">
          <template v-if="folders.length">
            <h3 class="overview-label">{{ t('overview.folders') }}</h3>
            <ul id="overview-folders" class="overview-grid is-folders">
              <li
                v-for="{ folder, count } in folders"
                :key="folder.id"
                :data-folder="folder.id"
                class="overview-card flex items-center gap-3 p-3"
                :class="dropClasses(folder.id)"
                :draggable="canEdit"
                @contextmenu="goalMenu?.open($event, { folder }, ($event.currentTarget as HTMLElement).querySelector('button')!)"
                @dragstart="onDragStart($event, 'folder', folder.id)"
                @dragend="onDragEnd"
                @dragover="onDragOver($event, 'folder', folder.id)"
                @dragleave="onDragLeave($event, folder.id)"
                @drop="onDrop($event, folder.id)"
              >
                <FolderIcon class="overview-folder-icon h-8 w-8 shrink-0" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <button type="button" data-open-folder class="overview-open truncate" :title="folder.name" :aria-label="t('folder.goals', { name: folder.name, count })" @click="openFolder(folder.id)">{{ folder.name }}</button>
                  <span class="block text-[11px] text-muted" aria-hidden="true">{{ t('overview.goalCount', { count }) }}</span>
                </span>
                <button
                  v-if="canEdit"
                  type="button"
                  class="overview-more is-on-card"
                  :data-folder-menu="folder.id"
                  aria-haspopup="menu"
                  :aria-label="t('folder.menu', { name: folder.name })"
                  :title="t('folder.menu', { name: folder.name })"
                  @click="goalMenu?.open($event, { folder })"
                >
                  <EllipsisVertical class="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            </ul>
          </template>
          <template v-if="goals.length">
            <h3 class="overview-label">{{ t('header.goals') }}</h3>
            <ul id="overview-goals" class="overview-grid">
              <li
                v-for="tab in goals"
                :key="tab.id"
                :data-goal="tab.id"
                class="overview-card flex flex-col justify-between gap-4 p-3"
                :class="dropClasses(tab.id)"
                :draggable="canEdit && state.ui.editingTabId !== tab.id"
                @contextmenu="state.ui.editingTabId !== tab.id && goalMenu?.open($event, { tab }, ($event.currentTarget as HTMLElement).querySelector('button')!)"
                @dragstart="onDragStart($event, 'goal', tab.id)"
                @dragend="onDragEnd"
                @dragover="onDragOver($event, 'goal', tab.id)"
                @dragleave="onDragLeave($event, tab.id)"
                @drop="onDrop($event, tab.id)"
              >
                <div class="flex items-start gap-2">
                  <input
                    v-if="state.ui.editingTabId === tab.id"
                    type="text"
                    :aria-label="t('goal.rename')"
                    :value="tab.tree.title"
                    class="relative z-[1] min-w-0 flex-1 rounded border border-line bg-canvas px-1.5 py-1 text-[13px] text-ink"
                    @keydown="onRenameKeydown($event, tab.id)"
                    @blur="commitRename(tab.id, $event)"
                  >
                  <button v-else type="button" data-open-goal class="overview-open line-clamp-2 min-h-[2.5em] flex-1 break-words" :title="tab.tree.title" @click="selectTab(tab.id)">{{ tab.tree.title }}</button>
                  <button
                    v-if="canEdit"
                    type="button"
                    class="overview-more is-on-card -me-1 -mt-1"
                    :data-goal-menu="tab.id"
                    aria-haspopup="menu"
                    :aria-label="t('goal.menu', { title: tab.tree.title })"
                    :title="t('goal.menu', { title: tab.tree.title })"
                    @click="goalMenu?.open($event, { tab })"
                  >
                    <EllipsisVertical class="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <div>
                  <span class="text-[11px] text-muted">{{ t('header.complete', { progress: progressOf(tab) }) }}</span>
                  <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-subtle" aria-hidden="true">
                    <div class="h-full rounded-full" :class="progressOf(tab) === 100 ? 'bg-emerald-500' : 'bg-amber-500'" :style="{ width: `${progressOf(tab)}%` }" />
                  </div>
                </div>
              </li>
            </ul>
          </template>
          <EmptyPlace v-else-if="!folders.length" :in-folder="Boolean(overviewFolder)" class="mt-16" />
        </template>
      </section>
    </div>
    <GoalMenu ref="goalMenu" @rename="rename" />
  </main>
</template>

<style>
.overview-place {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 40px;
    padding: 6px 12px;
    border-radius: 10px;
    color: var(--ink-muted, #4E5666);
    text-align: start;
}
.dark .overview-place { color: var(--goaal-dark-muted, #9AA1B2); }
.overview-place:hover { background: rgba(148, 163, 184, 0.14); }
.overview-place[aria-current="true"] { background: rgba(5, 150, 105, 0.12); color: var(--ink-primary, #11131A); }
.dark .overview-place[aria-current="true"] { background: rgba(52, 211, 153, 0.14); color: #F5F6FA; }
.overview-actions .p-button { font-size: 12px; }
.overview-label { margin: 1.5rem 0 0.625rem; font-size: 11px; font-weight: 500; color: var(--ink-muted, #4E5666); }
.dark .overview-label { color: var(--goaal-dark-muted, #9AA1B2); }
.overview-grid { display: grid; gap: 0.75rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 12.5rem), 1fr)); }
.overview-card {
    position: relative;
    border: 1px solid var(--border-subtle, #E2E3DC);
    border-radius: 14px;
    background: var(--surface-card, #FFFFFF);
}
.overview-card:hover { border-color: #059669; }
.overview-card[draggable="true"] { -webkit-user-drag: element; }
.overview-card.is-dragging { opacity: .45; }
.overview-card.drop-before { box-shadow: -3px 0 0 #059669; }
.overview-card.drop-after { box-shadow: 3px 0 0 #059669; }
[dir="rtl"] .overview-card.drop-before { box-shadow: 3px 0 0 #059669; }
[dir="rtl"] .overview-card.drop-after { box-shadow: -3px 0 0 #059669; }
.overview-card.drop-in, .overview-up.drop-in { box-shadow: 0 0 0 2px #059669; }
.overview-folder-icon { color: #059669; fill: rgba(5, 150, 105, 0.18); stroke-width: 1.5; }
.dark .overview-folder-icon { color: #34D399; fill: rgba(52, 211, 153, 0.18); }
/* The whole card opens, except its menu. */
.overview-open { display: block; max-width: 100%; text-align: start; font-size: 13px; font-weight: 500; line-height: 1.25; color: var(--ink-primary, #11131A); }
.overview-open.line-clamp-2 { display: -webkit-box; }
.dark .overview-open { color: #F5F6FA; }
.overview-card .overview-open::after { content: ''; position: absolute; inset: 0; border-radius: 14px; }
.overview-open:focus-visible { outline: none; }
.overview-open:focus-visible::after { outline: 2px solid var(--accent-primary, #059669); outline-offset: 2px; }
.overview-more { display: flex; align-items: center; justify-content: center; flex-shrink: 0; width: 32px; height: 32px; border-radius: 8px; color: var(--ink-muted, #4E5666); }
.overview-more.is-on-card { position: relative; z-index: 1; }
.dark .overview-more { color: var(--goaal-dark-muted, #9AA1B2); }
.overview-more:hover { background: rgba(148, 163, 184, 0.16); }
.overview-up { border-radius: 6px; padding: 0 4px; margin-inline-start: -4px; }
.overview-up:hover { text-decoration: underline; text-underline-offset: 4px; }
.overview-place:focus-visible, .overview-more:focus-visible, .overview-up:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: -2px; }
</style>
