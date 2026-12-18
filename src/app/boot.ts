// Starts the app logic. src/main.ts calls installAgentApi() before mounting and startApp()
// after mounting the Vue app.
import { ensureViewInitialized, initTheme, startSync } from './store.ts';
import { installAgentApi } from './agent.ts';
import { removeDevelopmentWorkers, setupPWA } from './pwa.ts';
import { startSharing } from './sharing.ts';
import { connectLocal } from './local-connect.ts';
import { loadOpenPreference } from './open-preference.ts';

export { installAgentApi, removeDevelopmentWorkers };

// Theme and PWA listeners, then (hosted site only) the local goaal app, then the first file sync (state.ui.ready becomes true), then
// share polling, then fit the active goal into the viewport if it was never fitted.
export async function startApp(): Promise<void> {
    initTheme();
    setupPWA();
    // On the hosted site, wait for this computer's goaal app (LocalConnect.vue explains).
    await connectLocal();
    await startSync();
    startSharing();
    void loadOpenPreference();
    ensureViewInitialized();
}
