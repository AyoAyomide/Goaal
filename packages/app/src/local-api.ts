// Where the web app finds the goaal app on this computer.
//   Local mode: the page was opened from goaal itself (http://127.0.0.1:4317), so API calls
//     use relative URLs on the same origin, as before.
//   Hosted mode: the page came from the hosted site. It holds no data and calls
//     http://127.0.0.1:<port> directly, sending the pairing token from `goaal pair`.

// The oldest local API this web app works with (API_VERSION in packages/server/src/constants/index.ts).
// 2 (Goaal 1.3): share codes and member lists in /api/shares.
// 3 (Goaal 1.5): gl_ task IDs. An older Goaal numbers every task again when this app saves, so an ID
// an agent knows would name another task.
export const MIN_API_VERSION = 3;
export const DEFAULT_LOCAL_PORT = 4317;
const TOKEN_KEY = 'goaal.pairing.token';
const PORT_KEY = 'goaal.pairing.port';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const hosted: boolean = typeof location !== 'undefined' && !LOOPBACK.has(location.hostname);

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function localPort(): number {
  const port = Number(stored(PORT_KEY));
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_LOCAL_PORT;
}

export const localOrigin = (): string => `http://127.0.0.1:${localPort()}`;
export const apiUrl = (path: string): string => hosted ? localOrigin() + path : path;
export const pairingToken = (): string | null => stored(TOKEN_KEY);

export function savePort(port: number): void {
  localStorage.setItem(PORT_KEY, String(port));
}

export function savePairing(token: string, port?: number): void {
  localStorage.setItem(TOKEN_KEY, token);
  if (port) savePort(port);
}

export function forgetPairing(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ }
}

let onUnpaired: (() => void) | null = null;
// src/app/local-connect.ts asks to hear when the local app stops accepting this browser.
export function whenUnpaired(handler: () => void): void { onUnpaired = handler; }

// fetch() for the local API: the right address, plus the pairing token in hosted mode.
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!hosted) return fetch(path, init);
  const headers = new Headers(init.headers);
  const token = pairingToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(apiUrl(path), { ...init, headers, credentials: 'omit' });
  if (response.status === 401 && path !== '/api/info') onUnpaired?.();
  return response;
}
