// Hosted mode only (see src/local-api.ts): before syncing, make sure the goaal app on this
// computer is running, new enough, and paired with this browser. LocalConnect.vue shows
// `connection` while it is not ready. Opened from localhost, none of this runs.
//
// Pairing: `goaal start --hosted` or `goaal pair --open` opens this site with
// #pair=<code>&port=<port>. The fragment never reaches the web server; the code is traded
// with the local app for a token kept in this browser, then removed from the address bar.
import { reactive } from 'vue';
import { askCloud, guest } from './guest.ts';
import { waitingInvite } from './invite.ts';
import { apiFetch, forgetPairing, hosted, inCloud, localOrigin, setHome, MIN_API_VERSION, pairingToken, savePairing, savePort, takeComputerChoice, whenUnpaired } from '../local-api.ts';

// opening: before the first card. welcome: the choice between online and this computer. ask: only this computer.
// checking: looking for Goaal on this computer, which can make the browser ask the person.
export type ConnectionStatus = 'opening' | 'welcome' | 'ask' | 'checking' | 'not-running' | 'update-needed' | 'not-paired' | 'ready';
export type Platform = 'mac' | 'windows' | 'linux' | 'mobile';

interface LocalInfo { app: string; version: string; apiVersion: number; paired: boolean }

export const connection = reactive({
  status: (hosted && !inCloud ? 'opening' : 'ready') as ConnectionStatus,
  // The person wants to see how to use Goaal online, instead of on this computer.
  online: false,
  version: '',
  pairError: '',
  pairing: false,
});

const RETRY_MS = 3000;
// Set once Goaal has opened in this browser, so the card can start on "Already installed".
// Not under goaal.pairing.*: other tabs check again when those keys change.
const CONNECTED_KEY = 'goaal.connected';
let wake: (() => void) | null = null;
let listening = false;

export function detectPlatform(): Platform {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } };
  const text = `${nav.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent}`.toLowerCase();
  if (nav.userAgentData?.mobile || /iphone|ipad|android|mobile/.test(text)) return 'mobile';
  if (text.includes('win')) return 'windows';
  if (text.includes('mac')) return 'mac';
  return 'linux';
}

// Safari (WebKit) blocks https pages from calling http://127.0.0.1 or http://localhost, so
// the hosted site cannot reach goaal there; Safari users use goaal's own copy instead.
export function blocksLocalApps(): boolean {
  const agent = navigator.userAgent;
  return /Safari\//.test(agent) && !/(Chrome|Chromium|CriOS|Edg|EdgiOS|Firefox|FxiOS|OPR)\//.test(agent);
}

// The install scripts are served next to this page (public/install.sh, public/install.ps1).
export function installCommand(platform: Platform): string {
  const site = new URL(import.meta.env.BASE_URL, location.href);
  return platform === 'windows'
    ? `irm ${new URL('install.ps1', site).href} | iex`
    : `curl -fsSL ${new URL('install.sh', site).href} | sh`;
}

// For a first visit: installs Goaal and opens it. A new install is not on the PATH of the
// window it was pasted into, so macOS and Linux call it by its full address (see install.sh).
export function firstInstallCommand(platform: Platform): string {
  const install = installCommand(platform);
  return platform === 'windows' ? `${install}; ${startCommand()}` : `${install} && ~/.local/bin/${startCommand()}`;
}

// For an AI assistant. It points to a text file (public/install.md), because an assistant that
// fetches the page itself gets no text.
export function agentPrompt(): string {
  return `Install Goaal for me by following ${new URL('install.md', new URL(import.meta.env.BASE_URL, location.href)).href}`;
}

// Safari cannot use the hosted site, so it opens goaal's own copy.
export const startCommand = (): string => `goaal start ${blocksLocalApps() ? '--local' : '--hosted'}`;

// True if Goaal has opened in this browser before, or it holds a pairing token.
export function connectedBefore(): boolean {
  try { return Boolean(localStorage.getItem(CONNECTED_KEY) || pairingToken()); } catch { return false; }
}

function rememberConnected(): void {
  try { localStorage.setItem(CONNECTED_KEY, '1'); } catch { /* storage unavailable */ }
}

async function info(): Promise<LocalInfo | null> {
  try {
    const response = await apiFetch('/api/info', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    const data = await response.json() as LocalInfo;
    return data.app === 'goaal' ? data : null;
  } catch { return null; }
}

function takePairingFragment(): { code: string; port?: number } | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('pair');
  if (!code) return null;
  history.replaceState(null, '', location.pathname + location.search);
  const port = Number(params.get('port'));
  return { code, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined };
}

export async function pairWithCode(code: string, port?: number): Promise<boolean> {
  connection.pairing = true;
  connection.pairError = '';
  try {
    if (port) savePort(port);
    const response = await fetch(`${localOrigin()}/api/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
      body: JSON.stringify({ code: code.trim() }), signal: AbortSignal.timeout(5000),
    });
    const data = await response.json().catch(() => ({})) as { token?: string; error?: string };
    if (!response.ok || !data.token) { connection.pairError = data.error || 'Pairing failed. Run goaal pair for a new code.'; return false; }
    savePairing(data.token, port);
    retryNow();
    return true;
  } catch {
    connection.pairError = 'Could not reach Goaal on this computer. Is it running? Run goaal start.';
    return false;
  } finally { connection.pairing = false; }
}

// Ask again now instead of waiting for the next retry (Retry button, after pairing).
export function retryNow(): void {
  const resume = wake;
  wake = null;
  resume?.();
}

const pause = (ms: number): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(() => { wake = null; resolve(); }, ms);
  wake = () => { clearTimeout(timer); resolve(); };
});

let choose: (() => void) | null = null;
// The person wants Goaal on this computer.
export function chooseComputer(): void {
  connection.online = false;
  choose?.();
  choose = null;
}

// Looking for Goaal on this computer makes the browser ask if this site may use apps there. So the page waits until
// the person chooses it, unless Goaal has opened in this browser before. Safari never asks: it always refuses.
async function welcome(): Promise<void> {
  const asked = askCloud();
  const chosen = takeComputerChoice();
  if (connectedBefore() || chosen) return;
  await asked;
  const online = guest.allowed && !waitingInvite.value;
  if (!online && blocksLocalApps()) return;
  // A pairing in another tab, while this one waited for the answer.
  if (connectedBefore()) return;
  connection.status = online ? 'welcome' : 'ask';
  await new Promise<void>(resolve => { choose = resolve; });
}

// Resolves once the local app is running, new enough, and paired.
export async function connectLocal(): Promise<void> {
  if (!hosted) return;
  if (inCloud) {
    // `goaal start --hosted` opened its link in this tab.
    addEventListener('hashchange', () => { if (location.hash.startsWith('#pair=')) location.reload(); });
    return;
  }
  const fragment = takePairingFragment();
  if (!listening) {
    // Another tab may pair; check again when it saves the token.
    addEventListener('storage', event => {
      if (!event.key?.startsWith('goaal.pairing')) return;
      if (event.newValue) chooseComputer();
      retryNow();
    });
    // A pairing link opened in a tab that already shows this page only changes the fragment.
    addEventListener('hashchange', () => {
      const link = takePairingFragment();
      if (link) void pairWithCode(link.code, link.port).then(chooseComputer);
    });
  }
  listening = true;
  if (fragment) {
    // Next time too, for someone who also has goals online.
    try { setHome('computer'); } catch { /* storage unavailable */ }
    void askCloud();
  } else await welcome();
  connection.status = 'checking';
  if (fragment) await pairWithCode(fragment.code, fragment.port);
  for (;;) {
    const local = await info();
    if (!local) connection.status = 'not-running';
    else if (!(local.apiVersion >= MIN_API_VERSION)) { connection.status = 'update-needed'; connection.version = local.version; }
    else if (!local.paired) { connection.status = 'not-paired'; connection.version = local.version; }
    else { connection.status = 'ready'; connection.version = local.version; rememberConnected(); return; }
    await pause(connection.status === 'not-paired' ? 10 * RETRY_MS : RETRY_MS);
  }
}

// Called when the local app rejects this browser's token (for example after goaal unpair).
function lostPairing(): void {
  if (!hosted || inCloud || connection.status !== 'ready') return;
  forgetPairing();
  connection.status = 'not-paired';
  void connectLocal();
}
whenUnpaired(lostPairing);
