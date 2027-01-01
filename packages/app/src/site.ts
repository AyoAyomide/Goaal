// The settings of the hosted site. They come from packages/app/.env when the web app is built, and are in the <meta>
// tags of the page (vite.config.ts). Goaal on a computer has none of them.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const hosted: boolean = typeof location !== 'undefined' && !LOOPBACK.has(location.hostname);

const setting = (name: string): string =>
  typeof document === 'undefined' ? '' : (document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '').replace(/\/$/, '');

// The server for goals online: GOAAL_CLOUD_URL.
// Empty: this site only says how to install Goaal.
export const cloudUrl: string = hosted ? setting('goaal-cloud') : '';
// The relay that the share window uses: GOAAL_RELAY_URL. Empty: the one this computer used last, or the window asks.
export const siteRelay: string = setting('goaal-relay');
// The sign-in service of that server: GOAAL_SIGN_IN_URL. Empty: everyone online is a guest, and nothing about sign-in
// shows.
export const signInUrl: string = cloudUrl ? setting('goaal-sign-in') : '';
// The website with this site's landing page, privacy and terms: GOAAL_WEBSITE_URL. Empty: the app shows no links to them.
export const website: string = setting('goaal-website');
// Popular playbooks catalog URL: GOAAL_POPULAR_PLAYBOOKS_URL. Empty on local/self-hosted builds: Popular tab is hidden.
export const popularPlaybooksUrl = (): string => setting('goaal-popular-playbooks');
