<!--
  The menu before the goals (#place-menu): which place is open, Drafts and the workspaces, and what someone can do with the
  open workspace. A place is a link, so it can open in a new tab too. It is a <details>, like "More options".
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import { Check, ChevronDown, Layers, LogIn, LogOut, Pencil, Plus, SquarePen, Trash2, Users } from '@lucide/vue';
import { access } from '../../app/access.ts';
import { waiting } from '../../app/copies.ts';
import { askLeave, askPlace, openPlace, openPlaceById, placeName, places, readPlaces } from '../../app/places.ts';
import { canSignIn, openSignIn } from '../../app/sign-in.ts';
import { openDialog } from '../../app/store.ts';
import { person, placeUrl } from '../../local-api.ts';
import { t } from '../../i18n/index.ts';

const menu = ref<HTMLDetailsElement | null>(null);

const name = computed(() => placeName(openPlace.value) || '…');
// A guest has only Drafts, and someone who just signed in too, until they make a workspace.
const onlyDrafts = computed(() => places.isDrafts && !places.list.some(({ kind }) => kind === 'workspace'));
const list = computed(() => person && places.list.length ? places.list : [openPlace.value]);

function close(focusToggle = false): void {
    if (!menu.value?.open) return;
    menu.value.open = false;
    if (focusToggle) menu.value.querySelector('summary')?.focus();
}

function onToggle(): void {
    if (menu.value?.open && person) void readPlaces();
}

// A click with a key, or with the middle button, opens a new tab as for any link.
function open(event: MouseEvent, id: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    close();
    void openPlaceById(id);
}

function onClick(event: MouseEvent): void {
    if ((event.target as Element).closest('button')) close();
}
function onDocumentClick(event: MouseEvent): void {
    if (menu.value && !menu.value.contains(event.target as Node | null)) close();
}
function onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && menu.value?.open) close(true);
}
onMounted(() => {
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onDocumentKeydown);
});
onBeforeUnmount(() => {
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('keydown', onDocumentKeydown);
});
</script>

<template>
  <details id="place-menu" ref="menu" class="place-menu relative" @click="onClick" @toggle="onToggle">
    <summary id="btn-places" class="place-menu-toggle" :aria-label="t('places.menu', { name })" :title="name">
      <component :is="places.isDrafts ? SquarePen : Layers" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span class="place-menu-name" :class="onlyDrafts && 'hidden sm:block'">{{ name }}</span>
      <ChevronDown class="h-3 w-3 shrink-0" aria-hidden="true" />
    </summary>
    <div class="place-menu-panel absolute left-0 top-full z-10 mt-2 w-[min(18rem,calc(100vw-1.5rem))] rounded-2xl border border-line bg-card p-1.5 text-xs shadow-lg rtl:left-auto rtl:right-0">
      <ul id="places" :aria-label="t('places.list')">
        <li v-for="place in list" :key="place.id">
          <a
            :href="placeUrl(place.id)"
            :data-place="place.id"
            :aria-current="place.id === openPlace.id ? 'true' : undefined"
            class="flex items-center gap-2 rounded-lg px-3 py-2 text-ink hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"
            @click="open($event, place.id)"
          >
            <component :is="place.kind === 'drafts' ? SquarePen : Layers" class="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium" :title="placeName(place)">{{ placeName(place) }}</span>
              <span v-if="waiting.ids.includes(place.id)" class="block text-[11px] text-amber-700 dark:text-amber-300">{{ t('places.unsaved') }}</span>
              <span v-else-if="place.kind === 'drafts'" class="block text-[11px] text-muted">{{ t('places.draftsNote') }}</span>
              <span v-else-if="place.people > 1" class="block text-[11px] text-muted">{{ t('places.people', { count: place.people }) }}</span>
            </span>
            <Check v-if="place.id === openPlace.id" class="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
          </a>
        </li>
      </ul>
      <template v-if="person">
        <Button id="btn-new-place" text severity="secondary" class="workspace-menu-action" aria-haspopup="dialog" @click="askPlace('new')">
          <Plus class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('places.new') }}</span>
        </Button>
        <div v-if="!places.isDrafts && !access.gone" class="mt-1.5 border-t border-line pt-1.5">
          <Button v-if="access.owner" id="btn-rename-place" text severity="secondary" class="workspace-menu-action" aria-haspopup="dialog" @click="askPlace('rename')">
            <Pencil class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('places.rename') }}</span>
          </Button>
          <Button id="btn-people" text severity="secondary" class="workspace-menu-action" aria-haspopup="dialog" @click="openDialog('people')">
            <Users class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('people.menu') }}</span>
          </Button>
          <Button v-if="access.owner" id="btn-delete-place" text severity="danger" class="workspace-menu-action" aria-haspopup="dialog" @click="askPlace('delete')">
            <Trash2 class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('places.delete') }}</span>
          </Button>
          <Button v-else id="btn-leave-place" text severity="danger" class="workspace-menu-action" aria-haspopup="dialog" @click="askLeave()">
            <LogOut class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('places.leave') }}</span>
          </Button>
        </div>
      </template>
      <div v-else class="mt-1.5 border-t border-line px-3 pb-1 pt-2.5 text-muted">
        <p id="places-sign-in-note">{{ t('places.signIn') }}</p>
        <Button v-if="canSignIn" id="btn-places-sign-in" type="button" size="small" class="mt-2" @click="openSignIn()">
          <LogIn class="h-3.5 w-3.5" aria-hidden="true" /><span>{{ t('signIn.title') }}</span>
        </Button>
      </div>
    </div>
  </details>
</template>

<style>
header.app-header:has(#place-menu[open]) { z-index: 50; }
.place-menu { flex-shrink: 0; border-inline-end: 1px solid var(--tab-line); border-bottom: 1px solid var(--tab-line); }
.place-menu-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 37px;
    max-width: 9.5rem;
    padding: 0 10px 0 12px;
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-primary, #11131A);
    cursor: pointer;
    list-style: none;
}
.place-menu-toggle::-webkit-details-marker { display: none; }
.dark .place-menu-toggle { color: #F5F6FA; }
.place-menu-toggle:hover { background: var(--tab-hover); }
.place-menu-toggle:focus-visible { outline: 2px solid var(--accent-primary, #059669); outline-offset: -2px; }
.place-menu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.place-menu-panel { max-height: calc(100dvh - 100px); overflow-y: auto; }
@media (max-width: 639px) { .place-menu-toggle { max-width: 7rem; padding: 0 8px 0 10px; } }
</style>
