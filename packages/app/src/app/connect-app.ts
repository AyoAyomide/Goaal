// An app such as ChatGPT or Claude asks for access to someone's goals online: https://goaal.app/#connect=<its request>.
// The server sends people here (access/apps.ts there), and StartPage.vue shows the card where they decide.
// Someone without goals here starts as a guest first. That reloads the page, so the request stays in the address
// until it is answered.
import { computed, reactive } from 'vue';
import { AppRequestError, readAppRequest, returnAddress } from '../../../server/src/shared/app-request.ts';
import type { AppRequest } from '../../../server/src/shared/app-request.ts';
import { apiFetch, person, PLACE_HEADER } from '../local-api.ts';
import { guest } from './guest.ts';

const START = '#connect=';

export const connecting = reactive({
  request: '',
  // The only place that the app can use. Empty for Drafts.
  place: '',
  // Which answer went back to the app.
  answered: '' as '' | 'allowed' | 'refused',
  busy: false,
  error: '',
});

export function showConnect(): void {
  if (!location.hash.startsWith(START)) return;
  Object.assign(connecting, { request: location.hash.slice(START.length), place: '', answered: '', busy: false, error: '' });
}

// Who asks, or why this can't work.
export const askingApp = computed<{ app?: AppRequest; problem?: string }>(() => {
  if (!guest.mcp) return { problem: 'Goaal can’t connect apps right now. Reload this page to try again.' };
  try { return { app: readAppRequest(new URLSearchParams(connecting.request), guest.mcp) }; } catch (error) {
    if (error instanceof AppRequestError) return { problem: error.message };
    throw error;
  }
});

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const PROGRAMS = new Set(['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:']);

function addressOf(text: unknown): URL | null {
  if (typeof text !== 'string' || /[\s\\#]/.test(text)) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.username || url.password) return null;
  return url.protocol === 'https:' || PROGRAMS.has(url.protocol) || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) ? url : null;
}

function sameDestination(returned: URL, expected: URL): boolean {
  return returned.origin === expected.origin
    && returned.protocol === expected.protocol
    && returned.host === expected.host
    && returned.pathname === expected.pathname;
}

function goBackToApp(url: string, answered: 'allowed' | 'refused'): void {
  const target = addressOf(url);
  if (!target) {
    connecting.error = 'That did not work. Try again.';
    return;
  }
  history.replaceState(null, '', location.pathname + location.search);
  // Still seen when a program on this computer opens instead of a page.
  connecting.answered = answered;
  location.href = target.href;
}

export async function allowApp(): Promise<void> {
  if (connecting.busy) return;
  const expected = addressOf(askingApp.value.app?.redirect);
  if (!expected) {
    connecting.error = 'That did not work. Try again.';
    return;
  }
  connecting.busy = true;
  connecting.error = '';
  try {
    const response = await apiFetch('/api/apps', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(person ? { [PLACE_HEADER]: connecting.place || person.drafts } : {}) }, body: JSON.stringify({ request: connecting.request }), signal: AbortSignal.timeout(15000) });
    const { url, error } = await response.json().catch(() => ({})) as { url?: string; error?: string };
    const target = url ? addressOf(url) : null;
    if (response.ok && target && sameDestination(target, expected)) goBackToApp(target.href, 'allowed');
    else connecting.error = error || 'That did not work. Try again.';
  } catch {
    connecting.error = 'Could not reach Goaal. Check your connection, then try again.';
  } finally { connecting.busy = false; }
}

export function refuseApp(app: AppRequest): void {
  goBackToApp(returnAddress(app, new URL(guest.mcp).origin, { error: 'access_denied' }), 'refused');
}

export function closeConnect(): void {
  history.replaceState(null, '', location.pathname + location.search);
  connecting.request = '';
}
