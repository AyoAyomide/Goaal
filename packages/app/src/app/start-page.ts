// The hosted site (goaal.app): the card that covers the app until someone starts online, or while there is something
// to say. StartPage.vue shows it. It never appears in Goaal on a computer.
//
// The site doesn't look for Goaal on this computer. It only says how to install it, and links to its address.
import { computed, reactive } from 'vue';
import { askCloud, askCloudUntilAnswered, guest } from './guest.ts';
import { connecting, showConnect } from './connect-app.ts';
import { isOnlineInvite, showInvite, shownInvite, takeInvite } from './invite.ts';
import { signIn } from './sign-in.ts';
import { followWorkspaceInvites, hasWorkspaceInvite } from './workspace-invite.ts';
import { DEFAULT_LOCAL_PORT, hosted, inCloud } from '../local-api.ts';

// opening: before the first card. online: start here. computer: how to use Goaal on this computer.
// moved: for people who used this site with the goals on their computer, which it could until Goaal 2.0.
export type StartView = 'opening' | 'online' | 'computer' | 'moved' | '';
export type Platform = 'mac' | 'windows' | 'linux' | 'mobile';

export const startPage = reactive({
  view: (hosted && !inCloud ? 'opening' : '') as StartView,
  // Where Goaal on this computer opens.
  local: `http://127.0.0.1:${DEFAULT_LOCAL_PORT}/`,
});

// What the card shows now, or '' for no card.
// join: an invite to a goal online, before someone started. After that, the join dialog opens (sharing.ts).
// connect: an app asks for access to the goals (connect-app.ts).
// workspace-invite: an invite to a workspace, before and after someone started (workspace-invite.ts).
// sign-in: everything about signing in (sign-in.ts). It is on top of what someone was doing, and they come back to that.
export const card = computed<StartView | 'ended' | 'invite' | 'join' | 'connect' | 'workspace-invite' | 'sign-in'>(() => {
  if (signIn.view) return 'sign-in';
  if (guest.ended) return 'ended';
  if (hasWorkspaceInvite.value && startPage.view !== 'opening') return 'workspace-invite';
  if (connecting.request && startPage.view !== 'opening') return 'connect';
  if (!shownInvite.value || startPage.view === 'opening') return startPage.view;
  if (!isOnlineInvite.value) return 'invite';
  return inCloud ? '' : guest.allowed ? 'join' : startPage.view;
});

// What Goaal 2.0 left in this browser when it connected to this site.
const CONNECTED_KEY = 'goaal.connected';
const TOKEN_KEY = 'goaal.pairing.token';

export function detectPlatform(): Platform {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } };
  const text = `${nav.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent}`.toLowerCase();
  if (nav.userAgentData?.mobile || /iphone|ipad|android|mobile/.test(text)) return 'mobile';
  if (text.includes('win')) return 'windows';
  if (text.includes('mac')) return 'mac';
  return 'linux';
}

// For a first visit: installs Goaal and opens it. The install scripts are served next to this page (public/install.sh,
// public/install.ps1). A new install is not on the PATH of the window it was pasted into, so macOS and Linux call it by
// its full address.
export function installCommand(platform: Platform): string {
  const site = new URL(import.meta.env.BASE_URL, location.href);
  return platform === 'windows'
    ? `irm ${new URL('install.ps1', site).href} | iex; goaal start`
    : `curl -fsSL ${new URL('install.sh', site).href} | sh && ~/.local/bin/goaal start`;
}

// For an AI assistant. It points to a text file (public/install.md), because an assistant that
// fetches the page itself gets no text.
export function agentPrompt(): string {
  return `Install Goaal for me by following ${new URL('install.md', new URL(import.meta.env.BASE_URL, location.href)).href}`;
}

// `goaal start --hosted` of Goaal 2.0 opens this site with #pair=<code>&port=<port>.
function cameFromComputer(): boolean {
  const params = new URLSearchParams(location.hash.slice(1));
  const opened = params.has('pair');
  if (opened) {
    history.replaceState(null, '', location.pathname + location.search);
    const port = Number(params.get('port'));
    if (Number.isInteger(port) && port > 0 && port < 65536) startPage.local = `http://127.0.0.1:${port}/`;
  }
  try {
    const before = Boolean(localStorage.getItem(CONNECTED_KEY) || localStorage.getItem(TOKEN_KEY));
    // This site can't use the token anymore.
    localStorage.removeItem(TOKEN_KEY);
    if (opened || before) localStorage.setItem(CONNECTED_KEY, '1');
    return opened || before;
  } catch { return opened; }
}

function readAddress(): void {
  showInvite();
  showConnect();
  if (location.hash.startsWith('#pair=') && cameFromComputer()) startPage.view = 'moved';
}

export function showComputer(): void { startPage.view = 'computer'; }
export function showOnline(): void { startPage.view = 'online'; }

// Closes what is on top: back to the goals of this guest, or to the first card.
export function goBack(): void {
  takeInvite();
  startPage.view = inCloud ? '' : guest.allowed ? 'online' : 'computer';
}

// Hosted site only. Returns whether the app opens now. Otherwise the card stays until the page reloads.
export async function openSite(): Promise<boolean> {
  readAddress();
  addEventListener('hashchange', readAddress);
  followWorkspaceInvites();
  if (inCloud) {
    const asked = askCloud();
    askCloudUntilAnswered();
    if (shownInvite.value || connecting.request) await asked;
    return true;
  }
  const moved = startPage.view === 'moved' || cameFromComputer();
  await askCloud();
  if (startPage.view === 'opening') startPage.view = moved ? 'moved' : guest.allowed ? 'online' : 'computer';
  return false;
}
