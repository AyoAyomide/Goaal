import { defineConfig, loadEnv } from 'vite';
import type { Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import tailwindConfig from './tailwind.config.ts';
import { compileTheme } from './theme-script.ts';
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
// Its landing page, privacy/ and terms/ belong to whoever hosts this site.
const websiteUrl = settings.GOAAL_WEBSITE_URL?.trim() ? new URL(settings.GOAAL_WEBSITE_URL.trim()) : null;
const website = websiteUrl ? `${websiteUrl.origin}${websiteUrl.pathname.replace(/\/$/, '')}` : '';
// The page never calls the relay itself: Goaal's server on the computer does. So it is not in the CSP.
const relay = settings.GOAAL_RELAY_URL?.trim() ? relayUrl(settings.GOAAL_RELAY_URL) : '';
// Popular playbooks catalog URL: only shown when configured via GOAAL_POPULAR_PLAYBOOKS_URL.
const popularPlaybooksUrl = settings.GOAAL_POPULAR_PLAYBOOKS_URL?.trim() ? new URL(settings.GOAAL_POPULAR_PLAYBOOKS_URL.trim()) : null;
const popularPlaybooks = popularPlaybooksUrl ? popularPlaybooksUrl.href : '';
const popularOrigin = popularPlaybooksUrl && popularPlaybooksUrl.origin !== cloud ? ` ${popularPlaybooksUrl.origin}` : '';
const addresses = (): Plugin => ({
  name: 'goaal-addresses',
  transformIndexHtml: html => html
    .replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${cloud}">`)
    .replace('<meta name="goaal-sign-in" content="">', `<meta name="goaal-sign-in" content="${signIn}">`)
    .replace('<meta name="goaal-relay" content="">', `<meta name="goaal-relay" content="${relay}">`)
    .replace('<meta name="goaal-website" content="">', `<meta name="goaal-website" content="${website}">`)
    .replace('<meta name="goaal-popular-playbooks" content="">', `<meta name="goaal-popular-playbooks" content="${popularPlaybooks}">`)
    // The text for search engines, before the app starts.
    .replace(/ · <a href="https:\/\/www\.goaal\.app\/(privacy|terms)\/">(\w+)<\/a>/g, (_, page, name) => website && ` · <a href="${website}/${page}/">${name}</a>`),
});
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:", "media-src 'self' blob:", "frame-src 'self' blob:",
  "font-src 'self'", `connect-src 'self'${cloud && ` ${cloud} ${cloud.replace(/^http/, 'ws')}`}${signIn && ` ${signIn}`}${popularOrigin}`,
  "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');
const contentSecurityPolicy = (): Plugin => ({
  name: 'goaal-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n    <meta http-equiv="Content-Security-Policy" content="${CSP}">`),
});

const here = fileURLToPath(new URL('./', import.meta.url));

// Files that are not the app, and the old addresses of the website's pages, which _redirects.goaal sends on.
const OLD_PAGES = ['overview', 'templates', 'agents', 'install', 'terms', 'privacy', 'planner-for-ai-agents', 'group-chat-for-ai-agents', 'shared-goals'];
const NOT_THE_APP = new RegExp(`/(${OLD_PAGES.join('|')})(/|$)|/(llms|llms-full|robots)\\.txt$|/sitemap\\.xml$|/install\\.(sh|ps1|md)$|/docs/.+\\.md$`);

// The redirects of one site: goaal.app has _redirects.goaal. Another site can have its own pages at those addresses.
const redirects = (): Plugin => ({
  name: 'goaal-redirects',
  generateBundle() {
    const file = `${here}_redirects.${process.env.GOAAL_SITE}`;
    if (process.env.GOAAL_SITE && existsSync(file)) this.emitFile({ type: 'asset', fileName: '_redirects', source: readFileSync(file, 'utf8') });
  },
});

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
    redirects(),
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
        background_color: '#F7F7F3',
        theme_color: '#059669',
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
        // Leave these to the server, also in the installed app.
        navigateFallbackDenylist: [/^\/api\//, NOT_THE_APP],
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
