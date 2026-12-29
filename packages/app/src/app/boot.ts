// Starts the app logic. src/main.ts calls installAgentStub() before mounting and startApp()
// after mounting the Vue app.
import { ensureViewInitialized, initTheme, startSync } from './store.ts';
import { installAgentStub, preloadAgentApi } from './agent-api.ts';
import { removeDevelopmentWorkers, setupPWA } from './pwa.ts';
import { followGuest } from './guest.ts';
import { startSharing } from './sharing.ts';
import { startTaskWork } from './task-work.ts';
import { openSite } from './start-page.ts';
import { hosted } from '../local-api.ts';

export { installAgentStub, removeDevelopmentWorkers };

// Theme and PWA listeners, then (hosted site only) the start page, then the first file sync (state.ui.ready becomes true), then
// share polling, then fit the active goal into the viewport if it was never fitted. Last, load the
// agent API (agent.ts) in idle time; until then the stand-in on window loads it on first call.
export async function startApp(): Promise<void> {
    initTheme();
    setupPWA();
    // On the hosted site, only for someone who has started online. StartPage.vue covers the app until then.
    if (hosted && !await openSite()) return;
    await startSync();
    followGuest();
    startSharing();
    startTaskWork();
    ensureViewInitialized();
    preloadAgentApi();
}
