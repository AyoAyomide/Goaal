// Starts the app logic. src/main.ts calls installAgentStub() before mounting and startApp()
// after mounting the Vue app.
import { createGoal, ensureViewInitialized, initTheme, startSync } from './store.ts';
import { TEMPLATE_TREES } from './model.ts';
import { installAgentStub, preloadAgentApi } from './agent-api.ts';
import { removeDevelopmentWorkers, setupPWA } from './pwa.ts';
import { followGuest } from './guest.ts';
import { startSharing } from './sharing.ts';
import { startTaskWork } from './task-work.ts';
import { openSite } from './start-page.ts';
import { followAccount } from './account.ts';
import { startSignIn } from './sign-in-return.ts';
import { hosted } from '../local-api.ts';
import { canEdit } from './access.ts';
import { followPlaces, preparePlaces } from './places.ts';
import { followTeam } from './workspace-people.ts';

export { installAgentStub, removeDevelopmentWorkers };

// Theme and PWA listeners, then (hosted site only) the sign-in and the start page, then the first file sync (state.ui.ready becomes true), then
// share polling, then fit the active goal into the viewport if it was never fitted. Last, load the
// agent API (agent.ts) in idle time; until then the stand-in on window loads it on first call.
export async function startApp(): Promise<void> {
    initTheme();
    setupPWA();
    if (!await startSignIn()) return;
    // On the hosted site, only for someone who has started online or signed in. StartPage.vue covers the app until then.
    if (hosted && !await openSite()) return;
    preparePlaces();
    await startSync();
    const params = new URLSearchParams(location.search);
    const requestedTemplate = params.get('template');
    if (requestedTemplate && canEdit.value && Object.prototype.hasOwnProperty.call(TEMPLATE_TREES, requestedTemplate)) {
        createGoal({ template: requestedTemplate });
        params.delete('template');
        const nextSearch = params.toString();
        history.replaceState(null, '', `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash}`);
    }
    followGuest();
    followPlaces();
    followTeam();
    followAccount();
    startSharing();
    startTaskWork();
    ensureViewInitialized();
    preloadAgentApi();
}
