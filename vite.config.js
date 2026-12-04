import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { workspaceStore } from './server/workspace-store.js';

export default defineConfig({
  plugins: [
    workspaceStore(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: 'auto',
      includeAssets: ['icons/*.png', 'icons/*.svg'],
      manifest: {
        id: '/',
        name: 'Goal Organogram — 2D Task Map',
        short_name: 'Goal Organogram',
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
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        cleanupOutdatedCaches: true,
      },
      // Offline caching is tested with the production build; caching source files
      // during development can mix an old HTML page with newly edited modules.
      devOptions: { enabled: false },
    }),
  ],
});
