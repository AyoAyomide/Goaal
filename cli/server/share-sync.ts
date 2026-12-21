// Shares single goals with people on other computers through a relay. Each computer
// keeps its own copy; changes are encrypted, sent to the relay, and merged by task ID
// with the same rules the browser uses. shares.json holds the share IDs and keys, so it is
// readable only by you and never included in exports.
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { mergeWorkspace } from '../../app/src/workspace-sync.ts';
import { validWorkspace } from './workspace-repository.ts';
import type { createWorkspaceRepository } from './workspace-repository.ts';
import { assignShortIds } from '../../app/src/short-ids.ts';
import { linksToInternalIds, linksToShortIds } from '../../app/src/task-links.ts';
import type { GoalNode, Workspace } from '../../app/src/types.ts';
import type { EncryptedPayload } from './share-crypto.ts';
import { createSettings } from './settings.ts';
import { decryptGoal, decryptName, deriveRoomAuth, encryptGoal, encryptName, generateKey, generateMemberId, makeCode, parseInvite, relayUrl, roomVerifier } from './share-crypto.ts';

const KEPT_NOTICES = 20;
// The hosted relay new shares use when no other relay is set: the Cloudflare relay in
// relay/worker. Share codes for shares on this relay leave the relay out, so never change
// this address: that would break those codes (not the shares).
export const DEFAULT_RELAY_URL = 'https://relay.goaal.app';
// Relays accept 30 MB requests (the most Cloud Run allows is 32 MB); keep room for the envelope.
const MAX_RELAY_BYTES = 30 * 1024 * 1024 - 64 * 1024;
const NO_CHANGE = Symbol('no change');

export type ShareRepository = ReturnType<typeof createWorkspaceRepository>;

// One shared goal in shares.json. `base` is the tree as last agreed with the relay.
export interface ShareEntry {
  tabId: string;
  role: 'host' | 'member';
  relay: string;
  shareId: string;
  key: string;
  memberId: string;
  version: number;
  base?: GoalNode;
  hostToken?: string;
  // Members only: the name last sent to the relay ('' or missing: none).
  sentName?: string;
  lastSyncAt?: string;
  error?: string;
}

// Why a shared goal stopped syncing, shown once in the app.
export interface ShareNotice {
  tabId: string;
  title: string;
  reason: string;
  at: string;
}

// shares.json.
export interface ShareState {
  relay?: string | null;
  shares: ShareEntry[];
  notices: ShareNotice[];
}

// The `data` of a relay reply ({ code, data, success }); which fields are set depends on the action.
export interface RelayData {
  hostToken?: string;
  version?: number;
  payload?: EncryptedPayload | null;
  errors?: unknown;
  joined?: number;
  online?: number;
  list?: RelayMember[];
  sockets?: boolean;
  removed?: boolean;
}

// One person who joined a goal you host, as the relay lists them (the Cloudflare relay and
// `goaal relay`). `name` is their display name, encrypted with the share key.
export interface RelayMember {
  memberId: string;
  joinedAt: number;
  online: boolean;
  name?: unknown;
}

// One person who joined, as Goaal shows them: name is null when they set none, or it
// could not be decrypted.
export interface ShareMember {
  memberId: string;
  joinedAt: number;
  online: boolean;
  name: string | null;
}

// Which shared goals to sync. With no plan, every goal is synced with the relay.
export interface SyncPlan {
  // Share IDs to sync with the relay now.
  full?: Iterable<string>;
  // Share IDs to sync only when the goal changed here since the last sync (no relay call otherwise).
  ifChanged?: Iterable<string>;
}

// What the background watcher needs to open a room socket for one share.
export interface ShareConnection {
  shareId: string;
  relay: string;
  memberId: string;
  auth: string;
}

export interface RelayReply {
  status: number;
  data: RelayData;
}

export interface ShareSummary {
  tabId: string;
  title: string | null;
  role: ShareEntry['role'];
  relay: string;
  code: string;
  lastSyncAt: string | null;
  error: string | null;
  members?: { joined?: number; online?: number };
}

export interface ShareOptions {
  fetch?: typeof globalThis.fetch;
  // Your name for goals others share with you. Default: `goaal config set name`.
  name?: () => Promise<string>;
  // The relay new shares use when none is set, and that share codes leave out.
  // Default: DEFAULT_RELAY_URL. Tests pass '' (no default) or a local relay.
  defaultRelay?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object';
const errorMessage = (error: unknown): string => (error as Error).message;
const errorCode = (error: unknown): unknown => (isObject(error) ? error.code : undefined);
const REMOVED_NOTICE = 'The host removed you from this goal. Your copy is kept.';
const wasRemoved = (reply: RelayReply): boolean => reply.status === 403 && typeof reply.data.errors === 'string' && /removed/.test(reply.data.errors);

// Fields that belong to one computer: short IDs are numbered per workspace.
function strip<T>(tree: T): T {
  return JSON.parse(JSON.stringify(tree), (key, value) => key === 'shortId' || key.startsWith('_') ? undefined : value);
}

// A goal as it is sent: without this computer's fields, and with task links naming internal IDs,
// since each member numbers short IDs differently. Converting is deterministic, so a goal with
// no edits always compares equal to what was sent last.
const outgoing = (tree: GoalNode, workspace: Workspace): GoalNode => linksToInternalIds(strip(tree), workspace);

// Puts a received tree into the workspace's numbering: short IDs for new tasks, and task links
// turned back into this computer's short IDs (links to tasks not here keep the internal ID).
function localize(tree: GoalNode, workspace: Workspace): void {
  assignShortIds(workspace);
  linksToShortIds(tree, workspace);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

function withShortIds(tree: GoalNode, local: GoalNode): GoalNode {
  const known = new Map<string, string>();
  const collect = (node: GoalNode): void => { if (node.shortId) known.set(node.id, node.shortId); (node.children || []).forEach(collect); };
  collect(local);
  const apply = (node: GoalNode): void => { if (known.has(node.id)) node.shortId = known.get(node.id); (node.children || []).forEach(apply); };
  apply(tree);
  return tree;
}

export function createShares(repository: ShareRepository, { fetch: request = globalThis.fetch, name: nameSetting, defaultRelay = DEFAULT_RELAY_URL }: ShareOptions = {}) {
  const file = join(repository.directory, 'shares.json');
  const settings = createSettings(repository.directory);
  const myName = async (): Promise<string> => {
    try { return await (nameSetting ?? settings.name)(); } catch { return ''; }
  };

  // The name field of a member's read: sent when the name changed since the last read, null
  // when it was removed. Relays that do not know names ignore it.
  async function nameField(entry: ShareEntry, name: string): Promise<{ name?: EncryptedPayload | null }> {
    if (entry.role !== 'member' || name === (entry.sentName ?? '')) return {};
    return { name: name ? await encryptName(entry.key, entry.shareId, entry.memberId, name) : null };
  }

  async function readState(): Promise<ShareState> {
    try {
      const state: unknown = JSON.parse(await readFile(file, 'utf8'));
      const field = (key: string): unknown => (state as Record<string, unknown>)[key];
      const shares = field('shares');
      const notices = field('notices');
      return { relay: (field('relay') as string | null) || null, shares: Array.isArray(shares) ? shares : [], notices: Array.isArray(notices) ? notices : [] };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { relay: null, shares: [], notices: [] };
      throw new Error(`Could not read ${file}: ${errorMessage(error)}`);
    }
  }

  async function writeState(state: ShareState): Promise<void> {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(state, null, 2) + '\n'); } finally { await handle.close(); }
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  // One process at a time changes shares.json, including the background sync.
  async function withState<T>(action: (state: ShareState) => Promise<T>): Promise<T> {
    await mkdir(repository.directory, { recursive: true, mode: 0o700 });
    const release = await lockfile.lock(file, {
      realpath: false, stale: 30000, update: 10000,
      retries: { retries: 60, minTimeout: 50, maxTimeout: 500, randomize: true },
    });
    try {
      const state = await readState();
      const result = await action(state);
      await writeState(state);
      return result;
    } finally { await release(); }
  }

  // The room proof for a share (see deriveRoomAuth), computed once per share.
  const proofs = new Map<string, Promise<string>>();
  const proofFor = (entry: Pick<ShareEntry, 'key' | 'shareId'>): Promise<string> => {
    const cacheKey = `${entry.shareId}:${entry.key}`;
    if (!proofs.has(cacheKey)) proofs.set(cacheKey, deriveRoomAuth(entry.key, entry.shareId));
    return proofs.get(cacheKey)!;
  };

  // Every relay call is a POST to /v2/share/<action> that answers { code, data, success }.
  // Each call proves it holds the key (Authorization: Goaal <proof>); relays that do not
  // check the proof ignore the header.
  async function relay(entry: Pick<ShareEntry, 'relay' | 'key' | 'shareId'>, action: string, body: unknown, { hostToken }: { hostToken?: string } = {}): Promise<RelayReply> {
    const text = JSON.stringify(body);
    if (Buffer.byteLength(text) > MAX_RELAY_BYTES) throw new Error('This goal is too large to share (30 MB at most, including images).');
    const response = await request(`${entry.relay}/v2/share/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${await proofFor(entry)}`, ...(hostToken ? { 'x-host-token': hostToken } : {}) },
      body: text,
      signal: AbortSignal.timeout(20000),
    });
    let data: RelayData = {};
    try { data = ((JSON.parse(await response.text()) || {}).data || {}) as RelayData; } catch { data = {}; }
    return { status: response.status, data };
  }
  const relayError = (status: number, data: RelayData): Error => new Error(status === 413 ? 'This goal is too large for the relay.'
    : typeof data.errors === 'string' ? `The relay said: ${data.errors}.` : `The relay returned ${status}.`);

  // Images travel inside the encrypted goal; locally they are files again.
  async function toPayload(entry: Pick<ShareEntry, 'key' | 'shareId'>, tree: GoalNode): Promise<EncryptedPayload> {
    const { tabs } = await repository.attachments.inlineWorkspace({ tabs: [{ id: 'shared', tree }] });
    return encryptGoal(entry.key, entry.shareId, { format: 'goaal-shared-goal', version: 1, tree: tabs[0].tree });
  }

  async function fromPayload(entry: Pick<ShareEntry, 'key' | 'shareId'>, payload: EncryptedPayload): Promise<GoalNode> {
    const value = await decryptGoal(entry.key, entry.shareId, payload);
    const shared = isObject(value) ? value : undefined;
    const workspace: unknown = { tabs: [{ id: 'shared', tree: strip(shared?.tree) }] };
    if (shared?.format !== 'goaal-shared-goal' || !validWorkspace(workspace)) throw new Error('The shared goal from the relay is not valid.');
    await repository.attachments.externalize(workspace);
    return workspace.tabs[0].tree;
  }

  // A goal, and the workspace it is in (task links are looked up across all goals).
  async function findTab(tabId: string) {
    const { workspace } = await repository.read();
    const tab = workspace?.tabs.find(item => item.id === tabId);
    return tab && workspace ? { tab, sent: () => outgoing(tab.tree, workspace) } : undefined;
  }

  // Writes a merged tree into the local goal, merging again with any edit made meanwhile.
  async function applyRemote(entry: ShareEntry, remote: GoalNode): Promise<GoalNode | undefined> {
    let merged: GoalNode | undefined;
    try {
      await repository.update(workspace => {
        const tab = workspace.tabs.find(item => item.id === entry.tabId);
        if (!tab) throw NO_CHANGE;
        const local = outgoing(tab.tree, workspace);
        merged = mergeWorkspace(entry.base, local, remote) as GoalNode;
        if (same(merged, local)) throw NO_CHANGE;
        tab.tree = withShortIds(structuredClone(merged), tab.tree);
        localize(tab.tree, workspace);
      });
    } catch (error) {
      if (error !== NO_CHANGE) throw error;
    }
    return merged;
  }

  function end(state: ShareState, entry: ShareEntry, title: string, reason: string): void {
    state.shares = state.shares.filter(item => item !== entry);
    state.notices = [...state.notices, { tabId: entry.tabId, title, reason, at: new Date().toISOString() }].slice(-KEPT_NOTICES);
  }

  // ifChanged: contact the relay only when the goal changed here since the last sync.
  async function syncEntry(state: ShareState, entry: ShareEntry, ifChanged = false): Promise<boolean> {
    const found = await findTab(entry.tabId);
    // A new name counts as a change, so it reaches the host soon.
    const name = entry.role === 'member' ? await myName() : '';
    if (found && ifChanged && same(found.sent(), entry.base) && (entry.role !== 'member' || name === (entry.sentName ?? ''))) return false;
    if (!found) {
      // The goal was deleted here: the host's deletion stops sharing; a member leaves.
      if (entry.role === 'host') await relay(entry, 'stop', { shareId: entry.shareId }, { hostToken: entry.hostToken });
      else await relay(entry, 'leave', { shareId: entry.shareId, memberId: entry.memberId });
      state.shares = state.shares.filter(item => item !== entry);
      return true;
    }
    const { tab } = found;
    const got = await relay(entry, 'read', { shareId: entry.shareId, memberId: entry.memberId, knownVersion: entry.version, ...await nameField(entry, name) });
    if (got.status === 404) { end(state, entry, tab.tree.title, entry.role === 'host' ? 'Sharing was stopped.' : 'The host stopped sharing this goal. Your copy is kept.'); return true; }
    if (wasRemoved(got)) { end(state, entry, tab.tree.title, REMOVED_NOTICE); return true; }
    if (got.status !== 200) throw relayError(got.status, got.data);
    if (entry.role === 'member') entry.sentName = name;

    let target = found.sent();
    if (got.data.payload && got.data.version !== entry.version) {
      const remote = await fromPayload(entry, got.data.payload);
      target = (await applyRemote(entry, remote)) ?? target;
      entry.base = remote;
      entry.version = got.data.version!; // A read that returns a payload always returns its version.
    }
    if (!same(target, entry.base)) {
      const put = await relay(entry, 'update', { shareId: entry.shareId, baseVersion: entry.version, memberId: entry.memberId, payload: await toPayload(entry, target) });
      if (put.status === 404) { end(state, entry, tab.tree.title, 'The host stopped sharing this goal. Your copy is kept.'); return true; }
      if (wasRemoved(put)) { end(state, entry, tab.tree.title, REMOVED_NOTICE); return true; }
      if (put.status === 200) {
        entry.version = put.data.version!; // A saved update always returns the new version.
        entry.base = target;
      } else if (put.status !== 409) throw relayError(put.status, put.data); // 409: someone else saved first; merge next time.
    }
    entry.lastSyncAt = new Date().toISOString();
    delete entry.error;
    return true;
  }

  // Relay for new shares: GOAAL_RELAY_URL, then the one you set or last used, then the default.
  const currentRelay = (state: ShareState): string | null => process.env.GOAAL_RELAY_URL || state.relay || defaultRelay || null;

  const summary = (entry: ShareEntry, title: string | null): ShareSummary => ({
    tabId: entry.tabId, title, role: entry.role, relay: entry.relay,
    code: makeCode(entry, defaultRelay), lastSyncAt: entry.lastSyncAt || null, error: entry.error || null,
  });

  return {
    file,

    async share(tabId: string, relayAddress?: string) {
      return withState(async state => {
        const found = await findTab(tabId);
        if (!found) throw new Error(`Goal not found: ${tabId}`);
        const { tab } = found;
        const existing = state.shares.find(item => item.tabId === tabId);
        if (existing) return summary(existing, tab.tree.title);
        const chosen = relayAddress || currentRelay(state);
        if (!chosen) throw new Error('No relay is set. Enter a relay address, or run goaal share relay <url>.');
        const address = relayUrl(chosen);
        const entry: ShareEntry = { tabId, role: 'host', relay: address, shareId: generateMemberId() + generateMemberId().slice(0, 6), key: generateKey(), memberId: generateMemberId(), version: 0, base: found.sent() };
        const verifier = await roomVerifier(await proofFor(entry));
        const created = await relay(entry, 'create', { shareId: entry.shareId, memberId: entry.memberId, verifier, payload: await toPayload(entry, entry.base!) });
        if (created.status !== 200) throw relayError(created.status, created.data);
        Object.assign(entry, { hostToken: created.data.hostToken, version: created.data.version, lastSyncAt: new Date().toISOString() });
        state.relay = address;
        state.shares.push(entry);
        return summary(entry, tab.tree.title);
      });
    },

    // Takes a share code, or a share link from older versions of Goaal.
    async join(code: string) {
      return withState(async state => {
        const { relay: address, shareId, key } = parseInvite(code, defaultRelay);
        const already = state.shares.find(item => item.shareId === shareId);
        if (already) throw new Error('This goal is already shared with you. Open it from your goals.');
        // tabId is set once the goal is in the workspace.
        const entry = { role: 'member', relay: address, shareId, key, memberId: generateMemberId(), version: 0 } as ShareEntry;
        const name = await myName();
        const got = await relay(entry, 'read', { shareId, memberId: entry.memberId, knownVersion: 0, ...await nameField(entry, name) });
        // Relays that check the proof answer a wrong key like a share that does not exist.
        if (got.status === 404) throw new Error('This share code no longer works. Check that you copied the whole code; the host may have stopped sharing.');
        if (wasRemoved(got)) throw new Error('The host removed you from this goal.');
        if (got.status !== 200) throw relayError(got.status, got.data);
        const tree = await fromPayload(entry, got.data.payload!); // Versions start at 1, so a read from 0 always has a payload.
        entry.tabId = `tab_${randomUUID()}`;
        await repository.update(workspace => {
          if (workspace.tabs.some(tab => tab.tree.id === tree.id)) throw new Error('You already have this goal in your workspace.');
          const tab = { id: entry.tabId, tree: structuredClone(tree) };
          workspace.tabs.push(tab);
          localize(tab.tree, workspace);
        });
        Object.assign(entry, { version: got.data.version, base: tree, sentName: name, lastSyncAt: new Date().toISOString() });
        state.shares.push(entry);
        return summary(entry, tree.title);
      });
    },

    // Sync shared goals once: all of them, or those a plan names. Errors are kept per goal
    // and shown in status.
    async sync(plan?: SyncPlan) {
      const full = plan ? new Set(plan.full) : null;
      const ifChanged = new Set(plan?.ifChanged);
      return withState(async state => {
        let synced = 0;
        for (const entry of [...state.shares]) {
          const whole = !full || full.has(entry.shareId);
          if (!whole && !ifChanged.has(entry.shareId)) continue;
          try { if (await syncEntry(state, entry, !whole)) synced++; }
          catch (error) { entry.error = errorMessage(error); }
        }
        return { synced };
      });
    },

    // The shares the background watcher should hold a room socket for.
    async connections(): Promise<ShareConnection[]> {
      const { shares } = await readState();
      return Promise.all(shares.map(async entry => ({ shareId: entry.shareId, relay: entry.relay, memberId: entry.memberId, auth: await proofFor(entry) })));
    },

    // Whether a relay can push changes over WebSockets (GET /v2/status answers sockets: true).
    async relaySupportsSockets(address: string): Promise<boolean> {
      try {
        const response = await request(`${address}/v2/status`, { signal: AbortSignal.timeout(10000) });
        const body = (await response.json()) as { data?: RelayData };
        return response.ok && body?.data?.sockets === true;
      } catch { return false; }
    },

    // People who joined a goal you host, with the names they set (decrypted here). Relays
    // that only count members return no list.
    async members(tabId: string): Promise<{ tabId: string; joined: number; online: number; members: ShareMember[] | null }> {
      const state = await readState();
      const entry = state.shares.find(item => item.tabId === tabId);
      if (!entry) throw new Error('This goal is not shared.');
      if (entry.role !== 'host') throw new Error('Only the person who shared this goal can see who joined.');
      const result = await relay(entry, 'members', { shareId: entry.shareId }, { hostToken: entry.hostToken });
      if (result.status !== 200) throw relayError(result.status, result.data);
      const list = Array.isArray(result.data.list) ? await Promise.all(result.data.list.map(async member => ({
        memberId: member.memberId, joinedAt: member.joinedAt, online: member.online,
        name: await decryptName(entry.key, entry.shareId, member.memberId, member.name),
      }))) : null;
      return { tabId, joined: result.data.joined ?? 0, online: result.data.online ?? 0, members: list };
    },

    // Removes one person from a goal you host: the relay closes their connection and refuses
    // their member ID. They keep their copy. They still hold the code, so to shut them out
    // for good, stop sharing and share again (that makes a new code).
    async remove(tabId: string, memberId: string) {
      const state = await readState();
      const entry = state.shares.find(item => item.tabId === tabId);
      if (!entry) throw new Error('This goal is not shared.');
      if (entry.role !== 'host') throw new Error('Only the person who shared this goal can remove people.');
      const result = await relay(entry, 'remove', { shareId: entry.shareId, memberId }, { hostToken: entry.hostToken });
      // Older relays have no remove route; their 404 names the route, not the share.
      if (result.status === 404 && result.data.errors !== 'share not found') {
        throw new Error('This relay cannot remove people. Stop sharing and share again instead.');
      }
      if (result.status !== 200) throw relayError(result.status, result.data);
      return { tabId, memberId, removed: result.data.removed !== false };
    },

    // Sets the relay for new shares (existing shares keep theirs). An empty value goes
    // back to the default.
    async setRelay(address?: string) {
      return withState(async state => {
        if (address) state.relay = relayUrl(address);
        else delete state.relay;
        return { relay: currentRelay(state), default: defaultRelay || null };
      });
    },

    async hasShares() {
      return (await readState()).shares.length > 0;
    },

    async stop(tabId: string) {
      return withState(async state => {
        const entry = state.shares.find(item => item.tabId === tabId);
        if (!entry) throw new Error('This goal is not shared.');
        if (entry.role !== 'host') throw new Error('Only the person who shared this goal can stop sharing. Use leave instead.');
        const result = await relay(entry, 'stop', { shareId: entry.shareId }, { hostToken: entry.hostToken });
        if (result.status !== 200 && result.status !== 404) throw relayError(result.status, result.data);
        state.shares = state.shares.filter(item => item !== entry);
        return { tabId, stopped: true };
      });
    },

    async leave(tabId: string) {
      return withState(async state => {
        const entry = state.shares.find(item => item.tabId === tabId);
        if (!entry) throw new Error('This goal is not shared.');
        if (entry.role === 'host') throw new Error('You shared this goal. Use stop to end sharing for everyone.');
        const result = await relay(entry, 'leave', { shareId: entry.shareId, memberId: entry.memberId });
        if (result.status !== 200 && result.status !== 404) throw relayError(result.status, result.data);
        state.shares = state.shares.filter(item => item !== entry);
        return { tabId, left: true };
      });
    },

    // Shared goals, with how many people joined and are online for goals you host.
    async status() {
      const state = await readState();
      const tabs = new Map(((await repository.read()).workspace?.tabs || []).map(tab => [tab.id, tab.tree.title]));
      const shares = await Promise.all(state.shares.map(async entry => {
        const result = summary(entry, tabs.get(entry.tabId) ?? null);
        if (entry.role === 'host') {
          try {
            const members = await relay(entry, 'members', { shareId: entry.shareId }, { hostToken: entry.hostToken });
            if (members.status === 200) result.members = { joined: members.data.joined, online: members.data.online };
          } catch { /* The relay is unreachable; the count is shown as unknown. */ }
        }
        return result;
      }));
      return { relay: currentRelay(state), shares, notices: state.notices };
    },

    async dismissNotices() {
      return withState(async state => { state.notices = []; return { dismissed: true }; });
    },
  };
}

export type Shares = ReturnType<typeof createShares>;

export interface ShareWatcherOptions {
  // How often relays without sockets are polled, and how often local edits are checked.
  pollMs?: number;
  // While a room socket is down, the share is checked over HTTP this often.
  fallbackMs?: number;
  // Reconnects back off from 1 s up to this.
  maxBackoffMs?: number;
  // Keep-alive ping on open sockets.
  pingMs?: number;
  // How long a relay's /v2/status answer is trusted.
  supportCacheMs?: number;
  WebSocket?: typeof globalThis.WebSocket;
  onError?: (message: string) => void;
}

interface Room {
  connection: ShareConnection;
  socket?: WebSocket;
  open: boolean;
  attempts: number;
  retry?: NodeJS.Timeout;
  ping?: NodeJS.Timeout;
  lastCheck: number;
}

// Close codes from the Cloudflare relay. After these the share has ended for this person, so
// sync once (to show why) and do not hurry to reconnect.
const ENDED_CODES = new Set([4003, 4004, 4005]);

// Keeps shared goals in sync while the app runs. Relays that support sockets (the Cloudflare
// relay) get one WebSocket per share: the relay says when someone saves, and only then does
// Goaal read the new version. Local edits are pushed when the goal changes here (call
// localChange(), and a cheap local check runs every pollMs). If a socket is down, Goaal
// reconnects with backoff and checks the share over HTTP once a minute meanwhile. Relays
// without sockets (the Cloud Run relay, `goaal relay`) are polled every pollMs, as before.
export function startShareWatcher(shares: Shares, options: ShareWatcherOptions = {}) {
  const {
    pollMs = 3000, fallbackMs = 60_000, maxBackoffMs = 60_000, pingMs = 30_000, supportCacheMs = 10 * 60_000,
    WebSocket: Socket = globalThis.WebSocket, onError = () => {},
  } = options;
  const rooms = new Map<string, Room>();
  const support = new Map<string, { sockets: boolean; at: number }>();
  const pending = { full: new Set<string>(), ifChanged: new Set<string>() };
  let running: Promise<void> | null = null;
  let stopped = false;
  let ticking = false;

  // One sync at a time; requests that arrive meanwhile are merged and run next.
  function request(plan: { full?: Iterable<string>; ifChanged?: Iterable<string> }): Promise<void> {
    for (const id of plan.full ?? []) pending.full.add(id);
    for (const id of plan.ifChanged ?? []) pending.ifChanged.add(id);
    if (!running) running = drain().finally(() => { running = null; });
    return running;
  }

  async function drain(): Promise<void> {
    while (!stopped && (pending.full.size || pending.ifChanged.size)) {
      const full = [...pending.full];
      const ifChanged = [...pending.ifChanged].filter(id => !pending.full.has(id));
      pending.full.clear();
      pending.ifChanged.clear();
      try { await shares.sync({ full, ifChanged }); }
      catch (error) { onError(errorMessage(error)); }
    }
  }

  async function supportsSockets(relay: string): Promise<boolean> {
    if (!Socket) return false;
    const known = support.get(relay);
    if (known && Date.now() - known.at < supportCacheMs) return known.sockets;
    const sockets = await shares.relaySupportsSockets(relay);
    support.set(relay, { sockets, at: Date.now() });
    return sockets;
  }

  function closeRoom(room: Room): void {
    clearTimeout(room.retry);
    clearInterval(room.ping);
    room.open = false;
    try { room.socket?.close(1000, 'done'); } catch { /* Already closed. */ }
    room.socket = undefined;
    rooms.delete(room.connection.shareId);
  }

  function connect(room: Room): void {
    if (stopped || rooms.get(room.connection.shareId) !== room) return;
    const { relay, shareId, memberId, auth } = room.connection;
    const url = `${relay.replace(/^http/, 'ws')}/v2/share/socket/${shareId}`;
    let socket: WebSocket;
    // The proof goes in the protocol header, not the URL, so it stays out of request logs.
    try { socket = new Socket(url, ['goaal-v1', `goaal-auth.${auth}`, `goaal-member.${memberId}`]); }
    catch (error) { onError(errorMessage(error)); return reconnect(room); }
    room.socket = socket;
    socket.addEventListener('open', () => {
      room.open = true;
      room.attempts = 0;
      room.ping = setInterval(() => { try { socket.send('ping'); } catch { /* Closing. */ } }, pingMs);
      room.ping.unref?.();
      // Catch up on anything saved while this socket was closed.
      void request({ full: [shareId] });
    });
    socket.addEventListener('message', event => {
      if (event.data === 'pong') return;
      let message: { type?: string } = {};
      try { message = JSON.parse(String(event.data)) as { type?: string }; } catch { return; }
      if (message.type === 'version') void request({ full: [shareId] });
      // Removed, stopped or left: one sync shows why and ends the share here.
      if (message.type === 'ended' && (message as { reason?: string }).reason !== 'replaced') void request({ full: [shareId] });
    });
    socket.addEventListener('close', event => {
      if (room.socket !== socket) return;
      room.open = false;
      room.socket = undefined;
      clearInterval(room.ping);
      if (stopped || rooms.get(shareId) !== room) return;
      if (ENDED_CODES.has(event.code)) void request({ full: [shareId] });
      reconnect(room);
    });
    // An error is always followed by close, which reconnects.
    socket.addEventListener('error', () => {});
  }

  // Exponential backoff with jitter: 1 s, 2 s, 4 s … up to maxBackoffMs, each 50–100%.
  function reconnect(room: Room): void {
    const delay = Math.min(maxBackoffMs, 1000 * 2 ** room.attempts) * (0.5 + Math.random() / 2);
    room.attempts++;
    clearTimeout(room.retry);
    room.retry = setTimeout(() => connect(room), delay);
    room.retry.unref?.();
  }

  async function tick(): Promise<void> {
    if (ticking || stopped) return;
    ticking = true;
    try {
      const connections = await shares.connections();
      const ids = new Set(connections.map(item => item.shareId));
      for (const room of [...rooms.values()]) if (!ids.has(room.connection.shareId)) closeRoom(room);
      const full: string[] = [];
      const ifChanged: string[] = [];
      const now = Date.now();
      for (const connection of connections) {
        if (!(await supportsSockets(connection.relay))) { full.push(connection.shareId); continue; }
        let room = rooms.get(connection.shareId);
        if (!room) {
          room = { connection, open: false, attempts: 0, lastCheck: now };
          rooms.set(connection.shareId, room);
          connect(room);
        }
        ifChanged.push(connection.shareId);
        if (!room.open && now - room.lastCheck >= fallbackMs) { room.lastCheck = now; full.push(connection.shareId); }
        if (room.open) room.lastCheck = now;
      }
      if (full.length || ifChanged.length) await request({ full, ifChanged });
    } catch (error) {
      onError(errorMessage(error));
    } finally { ticking = false; }
  }

  const timer = setInterval(() => { void tick(); }, pollMs);
  void tick();

  return {
    // Call when the workspace changed here; pushes shared goals that changed.
    localChange(): Promise<void> {
      return request({ ifChanged: [...rooms.keys()] });
    },
    // Share IDs with an open room socket.
    openSockets(): string[] {
      return [...rooms.values()].filter(room => room.open).map(room => room.connection.shareId);
    },
    tick,
    // Waits for the sync that is running, if any.
    idle(): Promise<void> {
      return running ?? Promise.resolve();
    },
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      for (const room of [...rooms.values()]) closeRoom(room);
      await running;
    },
  };
}
