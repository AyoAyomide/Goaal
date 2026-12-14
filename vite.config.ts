import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { workspaceStore } from './server/workspace-store.ts';

export default defineConfig({
  // Same port as the goaal server (DEFAULT_APP_PORT), so both serve one installed app.
  preview: { port: 4317, strictPort: true },
  plugins: [
    vue(),
    workspaceStore(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: 'auto',
      includeAssets: ['icons/*.png', 'icons/*.svg'],
      manifest: {
        // A name of its own, so another app installed from the same origin is never taken for Goaal.
        id: '/?app=goaal',
        name: 'Goaal — 2D Task Map',
        short_name: 'Goaal',
        description: 'Plan goals and tasks in an offline-ready visual workspace.',
        lang: 'en',
        categories: ['productivity', 'utilities'],
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f8fafc',
        theme_color: '#4f46e5',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Activate new builds without requiring every Goaal window to close.
        // Open pages keep their current code until the user refreshes.
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        // Image files are named by content hash and never change, so viewed images work offline.
        runtimeCaching: [{
          urlPattern: /\/api\/attachments\/[a-f0-9]{64}$/,
          handler: 'CacheFirst',
          options: { cacheName: 'goaal-images', expiration: { maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60 }, cacheableResponse: { statuses: [200] } },
        }],
        cleanupOutdatedCaches: true,
      },
      // Offline caching is tested with the production build; caching source files
      // during development can mix an old HTML page with newly edited modules.
      devOptions: { enabled: false },
    }),
  ],
});
