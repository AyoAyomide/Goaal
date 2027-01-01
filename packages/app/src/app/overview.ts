// The overview of the open place (PlaceOverview.vue): its folders and goals, as in a file manager. The store opens and
// closes it. Without a goal there is nothing else to show, so then it is always open.
import { computed } from 'vue';
import { canOnlyAdd } from './access.ts';
import { hasPlaces } from './places.ts';
import { hasGoal, hideOverview, showOverview, state } from './store.ts';

export const isOverviewShown = computed(() => hasPlaces.value && (state.ui.overview.open || (state.ui.ready && !hasGoal.value && !canOnlyAdd.value)));
// The folder that it shows, or null for the whole place.
export const overviewFolder = computed(() => state.workspace.folders?.find(({ id }) => id === state.ui.overview.folderId) ?? null);

export function toggleOverview(): void {
  if (state.ui.overview.open && (hasGoal.value || canOnlyAdd.value)) hideOverview();
  else showOverview();
}
