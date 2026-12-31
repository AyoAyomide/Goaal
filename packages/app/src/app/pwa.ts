// Progressive Web App status: online/offline and the service worker (offline readiness,
// update ready). Vite's PWA plugin generates the manifest and registers the service worker in
// production builds. State lives in `state.pwa` (store.ts); the texts below are exactly the legacy ones:
//   pwaStatusText  -> the badge's title ('Ready to work offline', 'Offline setup pending', ...)
//   pwaBadge       -> #pwa-status-badge { text: 'Offline Ready' | 'Online' | 'Offline Mode', title, className }
import { computed } from 'vue';
import { showToast, state } from './store.ts';

export const pwaStatusText = computed(() => {
    const { online, offlineState, updateReady } = state.pwa;
    if (updateReady) return 'Update ready. Refresh the page to use it.';
    if (offlineState === 'ready') return online ? 'Ready to work offline' : 'Offline. Keep working.';
    if (offlineState === 'failed') return 'Offline setup failed. Reopen while online to retry.';
    if (offlineState === 'dev') return online ? 'Offline mode works in the installed build' : 'Offline. Keep working.';
    if (offlineState === 'insecure') return online ? 'Use HTTPS to enable offline mode' : 'Offline. Keep working.';
    return online ? 'Offline setup pending' : 'Offline. Keep working.';
});

export const pwaBadge = computed(() => {
    const { online, offlineState, updateReady } = state.pwa;
    const good = online && offlineState === 'ready' && !updateReady;
    return {
        text: online ? (good ? 'Offline Ready' : 'Online') : 'Offline Mode',
        title: pwaStatusText.value,
        className: online
            ? 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
            : 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800',
    };
});

export function setupPWA(): void {
    const update = () => {
        state.pwa.online = navigator.onLine;
    };

    window.addEventListener('online', update);
    window.addEventListener('offline', update);

    if (import.meta.env.PROD) {
        if (!('serviceWorker' in navigator) || !window.isSecureContext) {
            state.pwa.offlineState = 'insecure';
        } else {
            navigator.serviceWorker.ready.then((registration) => {
                state.pwa.offlineState = 'ready';
                update();
                const watch = (worker: ServiceWorker | null) => worker?.addEventListener('statechange', () => {
                    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                        state.pwa.updateReady = true;
                        update();
                        showToast('Update ready. Refresh the page to use it.');
                    }
                });
                if (registration.waiting && navigator.serviceWorker.controller) state.pwa.updateReady = true;
                watch(registration.installing);
                registration.addEventListener('updatefound', () => watch(registration.installing));
                update();
            }).catch(() => { state.pwa.offlineState = 'failed'; update(); });
        }
    }
    update();
}

// In development, remove service workers left over from `vite dev` with the PWA dev worker:
// returns true when the page is reloading.
export async function removeDevelopmentWorkers(): Promise<boolean> {
    if (!import.meta.env.DEV || !('serviceWorker' in navigator)) return false;
    const registrations = await navigator.serviceWorker.getRegistrations();
    const developmentWorkers = registrations.filter(registration =>
        [registration.active, registration.waiting, registration.installing]
            .some(worker => worker?.scriptURL.includes('/dev-sw.js')));
    if (!developmentWorkers.length) return false;
    await Promise.all(developmentWorkers.map(registration => registration.unregister()));
    window.location.reload();
    return true;
}
