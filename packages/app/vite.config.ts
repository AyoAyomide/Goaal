import { defineConfig, loadEnv } from 'vite';
import type { Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import ts from 'typescript';
import tailwindConfig from './tailwind.config.ts';
import { relayUrl } from '../server/src/shared/share-code.ts';
import { goalApi } from '../server/src/node/vite-api.ts';

// The settings of the website: see .env.example. A value in the environment wins over one in .env.
// With GOAAL_SITE=<name>, .env.<name> counts too: goaal.app has .env.goaal (see wrangler.jsonc).
const settings = loadEnv(process.env.GOAAL_SITE || 'production', fileURLToPath(new URL('./', import.meta.url)), 'GOAAL_');
const base = settings.GOAAL_BASE || '/';

// Production builds carry their CSP in the page, so it works on any host. frame-ancestors only
// works as a header: see public/_headers.
const cloud = settings.GOAAL_CLOUD_URL?.trim() ? new URL(settings.GOAAL_CLOUD_URL.trim()).origin : '';
const signIn = settings.GOAAL_SIGN_IN_URL?.trim() ? new URL(settings.GOAAL_SIGN_IN_URL.trim()).origin : '';
// The page never calls the relay itself: Goaal's server on the computer does. So it is not in the CSP.
const relay = settings.GOAAL_RELAY_URL?.trim() ? relayUrl(settings.GOAAL_RELAY_URL) : '';
const addresses = (): Plugin => ({
  name: 'goaal-addresses',
  transformIndexHtml: html => html
    .replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${cloud}">`)
    .replace('<meta name="goaal-sign-in" content="">', `<meta name="goaal-sign-in" content="${signIn}">`)
    .replace('<meta name="goaal-relay" content="">', `<meta name="goaal-relay" content="${relay}">`),
});
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:", "font-src 'self'", `connect-src 'self'${cloud && ` ${cloud}`}${signIn && ` ${signIn}`}`,
  "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');
const contentSecurityPolicy = (): Plugin => ({
  name: 'goaal-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n    <meta http-equiv="Content-Security-Policy" content="${CSP}">`),
});

const here = fileURLToPath(new URL('./', import.meta.url));

// Static pages and files in public/ for search engines and AI agents (see tests/e2e/seo.spec.ts).
const SITE_PAGES = ['planner-for-ai-agents', 'group-chat-for-ai-agents', 'shared-goals', 'privacy'];
const SITE_FILES = new RegExp(`/(${SITE_PAGES.join('|')})(/|$)|/(llms|llms-full|robots)\\.txt$|/sitemap\\.xml$|/install\\.(sh|ps1|md)$|/docs/.+\\.md$`);

// src/theme.ts must run as a plain (non-module) script before the page paints, so it is
// compiled on its own to /theme.js instead of joining the app bundle.
const themeSource = fileURLToPath(new URL('./src/theme.ts', import.meta.url));
const compileTheme = (): string => ts.transpileModule(readFileSync(themeSource, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, removeComments: true },
}).outputText;
const themeScript = (): Plugin => ({
  name: 'goaal-theme-script',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== `${base}theme.js`) return next();
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end(compileTheme());
    });
  },
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'theme.js', source: compileTheme() });
  },
});

export default defineConfig({
  root: here,
  base,
  // Build output stays at the package root (dist/), where the goaal server and the
  // single-file binary look for it.
  build: { outDir: fileURLToPath(new URL('../../dist', import.meta.url)), emptyOutDir: true },
  // Same port as the goaal server (DEFAULT_APP_PORT), so both serve one installed app.
  preview: { port: 4317, strictPort: true },
  css: { postcss: { plugins: [tailwindcss(tailwindConfig), autoprefixer()] } },
  plugins: [
    themeScript(),
    vue(),
    goalApi(),
    contentSecurityPolicy(),
    addresses(),
    VitePWA({
      registerType: 'prompt',
      // A deferred script, so registering the service worker never holds up the first paint.
      injectRegister: 'script-defer',
      includeAssets: ['icons/*.png', 'icons/*.svg'],
      manifest: {
        // A name of its own, so another app installed from the same origin is never taken for Goaal.
        id: `${base}?app=goaal`,
        name: 'Goaal — 2D Task Map',
        short_name: 'Goaal',
        description: 'Turn a big goal into small steps you can see and tick off.',
        lang: 'en',
        categories: ['productivity', 'utilities'],
        start_url: base,
        scope: base,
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
        // The public pages for search engines and AI agents are not part of the app.
        globIgnores: [`{${SITE_PAGES.join(',')}}/**`, 'social-card.png'],
        navigateFallback: 'index.html',
        // Open these as the files they are, never as the app.
        navigateFallbackDenylist: [/^\/api\//, SITE_FILES],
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
