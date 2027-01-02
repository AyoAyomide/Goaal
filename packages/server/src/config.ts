// Every setting of the server. They come from the environment: from `.env` on Node.js (see
// node/env-file.ts and .env.example), and from the vars in wrangler.jsonc on Cloudflare. The same
// server runs in both; only these values say how it behaves.
import { MAX_WORKSPACE_BYTES } from './shared/attachments.ts';
import { MAX_TEXT } from './shared/limits.ts';
import { UPLOAD_LINKS } from './models/upload-tickets.ts';
import { relayUrl } from './shared/share-code.ts';

export const SETTING_NAMES = [
  'GOAAL_HOST', 'GOAAL_APP_PORT',
  'GOAAL_AUTH', 'GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS_URL', 'GOAAL_AUTH_KEYS', 'GOAAL_AUTH_NAME', 'GOAAL_AUTH_URL',
  'GOAAL_ALLOWED_ORIGINS', 'GOAAL_SHARDS', 'GOAAL_FILES',
  'GOAAL_MAX_GOALS', 'GOAAL_MAX_FOLDERS', 'GOAAL_MAX_PLAYBOOKS', 'GOAAL_MAX_TASKS', 'GOAAL_MAX_DATA_MB', 'GOAAL_MAX_HISTORY_MB', 'GOAAL_MAX_FILES_MB', 'GOAAL_MAX_FILE_MB', 'GOAAL_MAX_UPLOAD_LINKS', 'GOAAL_MAX_MESSAGE_LENGTH', 'GOAAL_MESSAGES_PER_MINUTE', 'GOAAL_MAX_WORKSPACES', 'GOAAL_MAX_PEOPLE', 'GOAAL_INVITE_DAYS', 'GOAAL_MAX_BODY_MB', 'GOAAL_LOG_REQUESTS',
  'GOAAL_GUEST_DAYS', 'GOAAL_GUEST_MAX_GOALS', 'GOAAL_GUEST_MAX_PLAYBOOKS', 'GOAAL_GUEST_MAX_TASKS', 'GOAAL_GUEST_MAX_DATA_MB', 'GOAAL_GUEST_MAX_HISTORY_MB', 'GOAAL_GUEST_MAX_FILES_MB', 'GOAAL_GUESTS_PER_ADDRESS', 'GOAAL_ADDRESS_REQUESTS', 'GOAAL_ADDRESS_HEADER',
  'GOAAL_MAX_VERSIONS', 'GOAAL_MAX_DELETED_GOALS', 'GOAAL_DELETED_DAYS', 'GOAAL_HISTORY_DELAY_MINUTES',
  'GOAAL_BACKUPS', 'GOAAL_RELAY_URL', 'GOAAL_RELAY_SECRET', 'GOAAL_SHARE_SYNC_SECONDS', 'GOAAL_MAX_SHARE_MB', 'GOAAL_BACKGROUND_SYNC',
  'GOAAL_SOCKETS', 'GOAAL_SOCKET_TICKET_SECONDS', 'GOAAL_MAX_TABS', 'GOAAL_SOCKET_HOURS', 'GOAAL_NEWS_WAIT_MS', 'GOAAL_NEWS_LONGEST_WAIT_SECONDS', 'GOAAL_NEWS_CHECK_SECONDS', 'GOAAL_PING_SECONDS', 'GOAAL_HIDDEN_TAB_SECONDS',
  'GOAAL_MCP_URL', 'GOAAL_APP_ACCESS_MINUTES', 'GOAAL_APP_DAYS', 'GOAAL_MAX_APPS', 'GOAAL_MAX_CONNECTION_LIMITS', 'GOAAL_AGENT_DAYS', 'GOAAL_MAX_AGENTS',
  'GOAAL_POPULAR_PLAYBOOKS',
] as const;
export type SettingName = typeof SETTING_NAMES[number];
const SIGN_IN_NAMES = SETTING_NAMES.filter(name => name.startsWith('GOAAL_AUTH_'));

// Not Vite's default 4173: other local Vite apps installed from that origin would share
// Goaal's app identity, so installing or opening Goaal could launch one of them instead.
export const DEFAULT_APP_PORT = 4317;
const MB = 1024 * 1024;
const MAX_SHARDS = 1000;

// Who signs the sign-in tokens, for which app, and the public keys that prove them (a JWKS): their
// address, or the keys themselves as JSON. `name`: under which people are saved, together with their ID. It is the issuer,
// unless it has a name of its own, so that the issuer can get another address and everyone keeps their goals.
export interface SignIn { issuer: string; audience: string; name: string; keysUrl?: string; keys?: string }
// For each workspace. `goalBytes`: all goals as they are now. `dataBytes`: what is in the database: goals, chats,
// and history that is not in files yet. `historyBytes`: all history, in files or not. `fileBytes`: all stored files.
// `maxFileBytes`: largest single attached file. `folders`: 0 where there can be none, which is in Drafts.
export interface GoalLimits { goals: number; folders: number; playbooks: number; tasks: number; goalBytes: number; dataBytes: number; historyBytes: number; fileBytes: number; maxFileBytes: number }
// Someone at a limit can still edit, tick off and finish work. That may take this much more, as a part of the limit.
export const RESERVE = 0.05;
// How much of the past stays: earlier versions of each goal, and deleted goals in each workspace, for how many days.
export interface Kept { versions: number; deletedGoals: number; deletedDays: number }

// People who did not sign in. `days`: how long their goals stay when nobody uses them. 0: no guests.
// `perAddress`: how many new ones a day from one address.
export interface Guests { days: number; perAddress: number; limits: GoalLimits }

// Apps that people connect, such as ChatGPT and Claude. `accessTime`: how long access works before the app must renew
// it, in milliseconds. `days`: after how many days without that an app must connect again. `max`: for each person.
export interface AppLimits { accessTime: number; days: number; max: number }

// The AI agents that Goaal remembers in each workspace. `days`: how long one that connected stays in Members when it does
// nothing. `max`: how many it remembers.
export interface AgentLimits { days: number; max: number }

// The people in each workspace. `max`: with the owner and the open invites. `inviteDays`: how long an invite works.
export interface PeopleLimits { max: number; inviteDays: number }

// The sockets that tell open pages about changes: models/news.ts. Times are in milliseconds. `maxTabs`: for each
// workspace. `maxAge`: after this, a page must connect again, and its access is checked again. `wait`: changes within
// this time become one message. `longestWait`: while changes keep coming, the wait doubles up to this. `ping`: how often a page checks its connection. `check`: how often it asks if it missed
// something. `hidden`: how long a page in the background keeps its socket. `ticketTime`: how long a page has to open a socket
// with its ticket: models/sqlite/socket-tables.ts.
export interface NewsLimits { ticketTime: number; maxTabs: number; maxAge: number; wait: number; longestWait: number; ping: number; check: number; hidden: number }

// What people write in the chat of a goal. `maxLength`: characters in one message. `perMinute`: for each person, in one goal.
export interface MessageLimits { maxLength: number; perMinute: number }

export interface Settings {
  // Links to upload a file that one person can have open in one workspace.
  uploadLinks: number;
  messages: MessageLimits;
  host: '127.0.0.1' | '0.0.0.0';
  port: number;
  // Missing: no sign-in, one person, and this computer only.
  signIn?: SignIn;
  // With sign-in: the address of packages/auth, where people and the goaal command sign in. Without it, only the web app
  // knows where that is, and the command needs a key.
  signInUrl?: string;
  // With sign-in: the web apps that may call this server.
  allowedOrigins: string[];
  // What each user can keep. Without sign-in there is no limit, unless one is set.
  limits: GoalLimits;
  // How many workspaces of their own someone can have. Drafts do not count.
  maxWorkspaces: number;
  people: PeopleLimits;
  kept: Kept;
  // With sign-in: the address where apps connect. Without it, agents need a key that the person makes.
  mcpUrl?: string;
  apps: AppLimits;
  // How many of their computers and apps someone can give less access than they have, in each workspace.
  connections: { max: number };
  agents: AgentLimits;
  // How long a new version of a goal waits before it goes from the database to a file, in milliseconds.
  historyDelay: number;
  // With sign-in only.
  guests: Guests;
  // Requests that one address can send in a minute. On Cloudflare it is REQUEST_LIMITER in wrangler.jsonc.
  addressRequests: number;
  // The header in which a proxy in front says where a request comes from.
  addressHeader?: string;
  // How many databases the goals are spread over.
  shards: number;
  // Where the contents of files are. A folder on Node.js, and r2 on Cloudflare. Each
  // checks that it can use it.
  files?: string;
  // The largest body of a save.
  maxBodyBytes: number;
  // The largest single attached file.
  maxFileBytes: number;
  logRequests: boolean;
  // On Node.js: for how many days with changes to keep a copy of each database. 0: none.
  backupDays: number;
  // Off in tests, which say themselves when to sync.
  backgroundSync: boolean;
  // With sign-in: the relay that all shared goals go through. Without it, goals can't be shared there.
  relay?: string;
  // Shared secret authenticating POST /api/shares/changed calls from the relay when not using a Cloudflare service binding.
  relaySecret?: string;
  // With sign-in: how long a shared goal can go without a question to the relay while someone looks at it.
  shareSync: number;
  // With sign-in: the largest shared goal, with its images. The server has it in memory as a whole.
  maxShareBytes: number;
  // Missing: no sockets, and pages ask for news themselves.
  news?: NewsLimits;
  // With sign-in: serve GET /api/playbooks/popular when enabled via GOAAL_POPULAR_PLAYBOOKS=1.
  popularPlaybooks: boolean;
}

export function parsePort(value: unknown): number {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Port must be a number from 1 to 65535.');
  }
  return Number(value);
}

function isUrl(value: string): boolean {
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' || (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname));
  } catch { return false; }
}

function hasKeys(value: string): boolean {
  try { return Array.isArray(JSON.parse(value).keys); } catch { return false; }
}

// Refuses settings that are unsafe, or that can't be what someone meant. A message names the setting,
// but not its value.
export function readSettings(values: object): Settings {
  const text = (name: SettingName): string | undefined => {
    const value = (values as Record<string, unknown>)[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const number = (name: SettingName, fallback: number): number => {
    const value = text(name);
    if (value !== undefined && !(Number.isFinite(Number(value)) && Number(value) > 0)) throw new Error(`${name} must be a number above 0.`);
    return Number(value ?? fallback);
  };
  function signIn(): SignIn {
    const [issuer, audience, keysUrl, keys] = [text('GOAAL_AUTH_ISSUER'), text('GOAAL_AUTH_AUDIENCE'), text('GOAAL_AUTH_KEYS_URL'), text('GOAAL_AUTH_KEYS')];
    if (!issuer || !audience || !(keysUrl || keys)) throw new Error('Sign-in is not set up. Set GOAAL_AUTH_ISSUER, GOAAL_AUTH_AUDIENCE, and GOAAL_AUTH_KEYS_URL or GOAAL_AUTH_KEYS.');
    if (keysUrl && !isUrl(keysUrl)) throw new Error('GOAAL_AUTH_KEYS_URL must be an https:// address.');
    if (keys && !hasKeys(keys)) throw new Error('GOAAL_AUTH_KEYS must be JSON with a list of keys.');
    return { issuer, audience, name: text('GOAAL_AUTH_NAME') ?? issuer, keysUrl, keys };
  }

  const whole = (name: SettingName, fallback: number): number => {
    const value = number(name, fallback);
    if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a whole number above 0.`);
    return value;
  };

  const shards = number('GOAAL_SHARDS', 1);
  if (!Number.isInteger(shards) || shards > MAX_SHARDS) throw new Error(`GOAAL_SHARDS must be a whole number from 1 to ${MAX_SHARDS}.`);
  const auth = text('GOAAL_AUTH') ?? 'none';
  if (auth !== 'none' && auth !== 'openid') throw new Error('GOAAL_AUTH must be none or openid.');
  const host = text('GOAAL_HOST') ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '0.0.0.0') throw new Error('GOAAL_HOST must be 127.0.0.1 (only this computer) or 0.0.0.0 (other computers too).');
  if (auth === 'none') {
    if (host === '0.0.0.0') throw new Error('With GOAAL_HOST=0.0.0.0 other computers can reach your goals, so it needs sign-in. Set GOAAL_AUTH=openid.');
    // Someone who set up sign-in expects it to be on.
    const unused = SIGN_IN_NAMES.find(text);
    if (unused) throw new Error(`${unused} is set, but sign-in is off. Set GOAAL_AUTH=openid, or remove ${unused}.`);
  }
  const limit = (name: SettingName, withSignIn: number): number => number(name, auth === 'openid' ? withSignIn : Infinity);
  const maxBodyBytes = number('GOAAL_MAX_BODY_MB', auth === 'openid' ? 8 : MAX_WORKSPACE_BYTES / MB) * MB;
  const maxFileBytes = number('GOAAL_MAX_FILE_MB', 10) * MB;
  // The web app sends all goals when it saves. If agents could add more than fits in that, the person could not
  // even delete anymore. A part is left for the reserve, and for what is sent around the goals.
  const goalBytes = auth === 'openid' ? maxBodyBytes * 0.9 : Infinity;
  const limits = { goalBytes, goals: limit('GOAAL_MAX_GOALS', 100), folders: limit('GOAAL_MAX_FOLDERS', 100), playbooks: limit('GOAAL_MAX_PLAYBOOKS', 50), tasks: limit('GOAAL_MAX_TASKS', 5000), dataBytes: limit('GOAAL_MAX_DATA_MB', 100) * MB, historyBytes: limit('GOAAL_MAX_HISTORY_MB', 100) * MB, fileBytes: limit('GOAAL_MAX_FILES_MB', 100) * MB, maxFileBytes };
  const guestDays = Number(text('GOAAL_GUEST_DAYS') ?? 7);
  if (!Number.isSafeInteger(guestDays) || guestDays < 0) throw new Error('GOAAL_GUEST_DAYS must be a whole number of days, or 0 for no guests.');
  const guests: Guests = {
    days: auth === 'openid' ? guestDays : 0,
    perAddress: whole('GOAAL_GUESTS_PER_ADDRESS', 10),
    // Never more than someone who signed in.
    limits: {
      goalBytes,
      goals: Math.min(limits.goals, number('GOAAL_GUEST_MAX_GOALS', 20)),
      // All goals of a guest are drafts.
      folders: 0,
      playbooks: Math.min(limits.playbooks, number('GOAAL_GUEST_MAX_PLAYBOOKS', 10)),
      tasks: Math.min(limits.tasks, number('GOAAL_GUEST_MAX_TASKS', 1000)),
      dataBytes: Math.min(limits.dataBytes, number('GOAAL_GUEST_MAX_DATA_MB', 2) * MB),
      historyBytes: Math.min(limits.historyBytes, number('GOAAL_GUEST_MAX_HISTORY_MB', 5) * MB),
      fileBytes: Math.min(limits.fileBytes, number('GOAAL_GUEST_MAX_FILES_MB', 10) * MB),
      maxFileBytes,
    },
  };
  const historyMinutes = whole('GOAAL_HISTORY_DELAY_MINUTES', 10);
  if (historyMinutes > 24 * 60) throw new Error('GOAAL_HISTORY_DELAY_MINUTES can be 1440 at most, which is a day.');
  const addressHeader = text('GOAAL_ADDRESS_HEADER');
  if (addressHeader && !/^[A-Za-z0-9-]+$/.test(addressHeader)) throw new Error('GOAAL_ADDRESS_HEADER must be the name of a header, such as X-Forwarded-For.');
  const backupDays = Number(text('GOAAL_BACKUPS') ?? (auth === 'openid' ? 0 : 7));
  if (!Number.isInteger(backupDays) || backupDays < 0) throw new Error('GOAAL_BACKUPS must be a whole number of days, or 0 for no copies.');
  const maxMessageLength = whole('GOAAL_MAX_MESSAGE_LENGTH', 10_000);
  if (maxMessageLength > MAX_TEXT) throw new Error(`GOAAL_MAX_MESSAGE_LENGTH can be ${MAX_TEXT} at most.`);
  const relayText = text('GOAAL_RELAY_URL');
  if (relayText && !isUrl(relayText)) throw new Error('GOAAL_RELAY_URL must be an https:// address.');
  const relay = relayText && relayUrl(relayText);
  const relaySecret = text('GOAAL_RELAY_SECRET');
  const maxShareBytes = number('GOAAL_MAX_SHARE_MB', 8) * MB;
  if (maxShareBytes > 30 * MB) throw new Error('GOAAL_MAX_SHARE_MB can be 30 at most: a relay takes no more.');
  const allowedOrigins = (text('GOAAL_ALLOWED_ORIGINS') ?? '').split(',').map(origin => origin.trim()).filter(Boolean);
  for (const origin of allowedOrigins) {
    if (!isUrl(origin) || new URL(origin).origin !== origin) throw new Error('GOAAL_ALLOWED_ORIGINS must be addresses such as https://goaal.app, without a path, separated by commas.');
  }
  const signInUrl = text('GOAAL_AUTH_URL');
  if (signInUrl && (!isUrl(signInUrl) || new URL(signInUrl).origin !== signInUrl)) throw new Error('GOAAL_AUTH_URL must be an address such as https://auth.example.com, without a path.');
  const mcpUrl = text('GOAAL_MCP_URL');
  if (mcpUrl && (!isUrl(mcpUrl) || new URL(mcpUrl).origin !== mcpUrl)) throw new Error('GOAAL_MCP_URL must be an address such as https://mcp.example.com, without a path.');
  // People allow an app on the website.
  if (mcpUrl && !allowedOrigins.length) throw new Error('GOAAL_MCP_URL needs the address of your web app first, in GOAAL_ALLOWED_ORIGINS.');
  return {
    host,
    port: parsePort(text('GOAAL_APP_PORT') ?? DEFAULT_APP_PORT),
    ...(auth === 'openid' ? { signIn: signIn() } : {}),
    allowedOrigins,
    limits,
    maxWorkspaces: whole('GOAAL_MAX_WORKSPACES', 5),
    people: { max: whole('GOAAL_MAX_PEOPLE', 50), inviteDays: whole('GOAAL_INVITE_DAYS', 7) },
    guests,
    addressRequests: whole('GOAAL_ADDRESS_REQUESTS', 600),
    addressHeader,
    kept: { versions: whole('GOAAL_MAX_VERSIONS', 20), deletedGoals: whole('GOAAL_MAX_DELETED_GOALS', 100), deletedDays: whole('GOAAL_DELETED_DAYS', 30) },
    ...(signInUrl ? { signInUrl } : {}),
    ...(mcpUrl ? { mcpUrl } : {}),
    apps: { accessTime: whole('GOAAL_APP_ACCESS_MINUTES', 60) * 60_000, days: whole('GOAAL_APP_DAYS', 90), max: whole('GOAAL_MAX_APPS', 20) },
    connections: { max: whole('GOAAL_MAX_CONNECTION_LIMITS', 200) },
    agents: { days: whole('GOAAL_AGENT_DAYS', 30), max: whole('GOAAL_MAX_AGENTS', 100) },
    historyDelay: historyMinutes * 60_000,
    shards,
    files: text('GOAAL_FILES'),
    maxBodyBytes,
    maxFileBytes,
    uploadLinks: whole('GOAAL_MAX_UPLOAD_LINKS', UPLOAD_LINKS),
    messages: { maxLength: maxMessageLength, perMinute: whole('GOAAL_MESSAGES_PER_MINUTE', 30) },
    logRequests: text('GOAAL_LOG_REQUESTS') === '1',
    backupDays,
    backgroundSync: text('GOAAL_BACKGROUND_SYNC') !== '0',
    relay,
    ...(relaySecret ? { relaySecret } : {}),
    shareSync: number('GOAAL_SHARE_SYNC_SECONDS', 8) * 1000,
    maxShareBytes,
    popularPlaybooks: text('GOAAL_POPULAR_PLAYBOOKS') === '1',
    ...(text('GOAAL_SOCKETS') === '0' ? {} : { news: {
      ticketTime: number('GOAAL_SOCKET_TICKET_SECONDS', 30) * 1000,
      maxTabs: whole('GOAAL_MAX_TABS', 50), maxAge: number('GOAAL_SOCKET_HOURS', 12) * 60 * 60_000, wait: number('GOAAL_NEWS_WAIT_MS', 300), longestWait: number('GOAAL_NEWS_LONGEST_WAIT_SECONDS', 5) * 1000,
      ping: number('GOAAL_PING_SECONDS', 60) * 1000, check: number('GOAAL_NEWS_CHECK_SECONDS', 300) * 1000, hidden: number('GOAAL_HIDDEN_TAB_SECONDS', 300) * 1000,
    } }),
  };
}
