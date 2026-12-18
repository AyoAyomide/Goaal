// Shares single goals with people on other computers through a relay. Each computer
// keeps its own copy; changes are encrypted, sent to the relay, and merged by task ID
// with the same rules the browser uses. shares.json holds the links and keys, so it is
// readable only by you and never included in exports.
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { mergeWorkspace } from '../../app/src/workspace-sync.ts';
import { validWorkspace } from './workspace-repository.ts';
import type { createWorkspaceRepository } from './workspace-repository.ts';
import type { GoalNode } from '../../app/src/types.ts';
import type { EncryptedPayload } from './share-crypto.ts';
import { decryptGoal, encryptGoal, generateKey, generateMemberId, makeLink, parseLink, relayUrl } from './share-crypto.ts';

const KEPT_NOTICES = 20;
// The hosted relay new shares use when no other relay is set. Empty until the relay/
// service is deployed; set it to that service's https:// address then.
export const DEFAULT_RELAY_URL = '';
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
  link: string;
  lastSyncAt: string | null;
  error: string | null;
  members?: { joined?: number; online?: number };
}

export interface ShareOptions {
  fetch?: typeof globalThis.fetch;
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object';
const errorMessage = (error: unknown): string => (error as Error).message;
const errorCode = (error: unknown): unknown => (isObject(error) ? error.code : undefined);

// Fields that belong to one computer: short IDs are numbered per workspace.
function strip<T>(tree: T): T {
  return JSON.parse(JSON.stringify(tree), (key, value) => key === 'shortId' || key.startsWith('_') ? undefined : value);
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

export function createShares(repository: ShareRepository, { fetch: request = globalThis.fetch }: ShareOptions = {}) {
  const file = join(repository.directory, 'shares.json');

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

  // Every relay call is a POST to /v2/share/<action> that answers { code, data, success }.
  async function relay(entry: Pick<ShareEntry, 'relay'>, action: string, body: unknown, { hostToken }: { hostToken?: string } = {}): Promise<RelayReply> {
    const text = JSON.stringify(body);
    if (Buffer.byteLength(text) > MAX_RELAY_BYTES) throw new Error('This goal is too large to share (30 MB at most, including images).');
    const response = await request(`${entry.relay}/v2/share/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(hostToken ? { 'x-host-token': hostToken } : {}) },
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

  const findTab = async (tabId: string) => (await repository.read()).workspace?.tabs.find(tab => tab.id === tabId);

  // Writes a merged tree into the local goal, merging again with any edit made meanwhile.
  async function applyRemote(entry: ShareEntry, remote: GoalNode): Promise<GoalNode | undefined> {
    let merged: GoalNode | undefined;
    try {
      await repository.update(workspace => {
        const tab = workspace.tabs.find(item => item.id === entry.tabId);
        if (!tab) throw NO_CHANGE;
        const local = strip(tab.tree);
        merged = mergeWorkspace(entry.base, local, remote) as GoalNode;
        if (same(merged, local)) throw NO_CHANGE;
        tab.tree = withShortIds(structuredClone(merged), tab.tree);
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

  async function syncEntry(state: ShareState, entry: ShareEntry): Promise<void> {
    const tab = await findTab(entry.tabId);
    if (!tab) {
      // The goal was deleted here: the host's deletion stops sharing; a member leaves.
      if (entry.role === 'host') await relay(entry, 'stop', { shareId: entry.shareId }, { hostToken: entry.hostToken });
      else await relay(entry, 'leave', { shareId: entry.shareId, memberId: entry.memberId });
      state.shares = state.shares.filter(item => item !== entry);
      return;
    }
    const got = await relay(entry, 'read', { shareId: entry.shareId, memberId: entry.memberId, knownVersion: entry.version });
    if (got.status === 404) return end(state, entry, tab.tree.title, entry.role === 'host' ? 'Sharing was stopped.' : 'The host stopped sharing this goal. Your copy is kept.');
    if (got.status !== 200) throw relayError(got.status, got.data);

    let target = strip(tab.tree);
    if (got.data.payload && got.data.version !== entry.version) {
      const remote = await fromPayload(entry, got.data.payload);
      target = (await applyRemote(entry, remote)) ?? target;
      entry.base = remote;
      entry.version = got.data.version!; // A read that returns a payload always returns its version.
    }
    if (!same(target, entry.base)) {
      const put = await relay(entry, 'update', { shareId: entry.shareId, baseVersion: entry.version, memberId: entry.memberId, payload: await toPayload(entry, target) });
      if (put.status === 404) return end(state, entry, tab.tree.title, 'The host stopped sharing this goal. Your copy is kept.');
      if (put.status === 200) {
        entry.version = put.data.version!; // A saved update always returns the new version.
        entry.base = target;
      } else if (put.status !== 409) throw relayError(put.status, put.data); // 409: someone else saved first; merge next time.
    }
    entry.lastSyncAt = new Date().toISOString();
    delete entry.error;
  }

  // Relay for new shares: GOAAL_RELAY_URL, then the one you set or last used, then the default.
  const currentRelay = (state: ShareState): string | null => process.env.GOAAL_RELAY_URL || state.relay || DEFAULT_RELAY_URL || null;

  const summary = (entry: ShareEntry, title: string | null): ShareSummary => ({
    tabId: entry.tabId, title, role: entry.role, relay: entry.relay,
    link: makeLink(entry.relay, entry.shareId, entry.key), lastSyncAt: entry.lastSyncAt || null, error: entry.error || null,
  });

  return {
    file,

    async share(tabId: string, relayAddress?: string) {
      return withState(async state => {
        const tab = await findTab(tabId);
        if (!tab) throw new Error(`Goal not found: ${tabId}`);
        const existing = state.shares.find(item => item.tabId === tabId);
        if (existing) return summary(existing, tab.tree.title);
        const chosen = relayAddress || currentRelay(state);
        if (!chosen) throw new Error('No relay is set. Enter a relay address, or run goaal share relay <url>.');
        const address = relayUrl(chosen);
        const entry: ShareEntry = { tabId, role: 'host', relay: address, shareId: generateMemberId() + generateMemberId().slice(0, 6), key: generateKey(), memberId: generateMemberId(), version: 0, base: strip(tab.tree) };
        const created = await relay(entry, 'create', { shareId: entry.shareId, memberId: entry.memberId, payload: await toPayload(entry, entry.base!) });
        if (created.status !== 200) throw relayError(created.status, created.data);
        Object.assign(entry, { hostToken: created.data.hostToken, version: created.data.version, lastSyncAt: new Date().toISOString() });
        state.relay = address;
        state.shares.push(entry);
        return summary(entry, tab.tree.title);
      });
    },

    async join(link: string) {
      return withState(async state => {
        const { relay: address, shareId, key } = parseLink(link);
        const already = state.shares.find(item => item.shareId === shareId);
        if (already) throw new Error('This goal is already shared with you. Open it from your goals.');
        // tabId is set once the goal is in the workspace.
        const entry = { role: 'member', relay: address, shareId, key, memberId: generateMemberId(), version: 0 } as ShareEntry;
        const got = await relay(entry, 'read', { shareId, memberId: entry.memberId, knownVersion: 0 });
        if (got.status === 404) throw new Error('This share link no longer works. The host may have stopped sharing.');
        if (got.status !== 200) throw relayError(got.status, got.data);
        const tree = await fromPayload(entry, got.data.payload!); // Versions start at 1, so a read from 0 always has a payload.
        entry.tabId = `tab_${randomUUID()}`;
        await repository.update(workspace => {
          if (workspace.tabs.some(tab => tab.tree.id === tree.id)) throw new Error('You already have this goal in your workspace.');
          workspace.tabs.push({ id: entry.tabId, tree: structuredClone(tree) });
        });
        Object.assign(entry, { version: got.data.version, base: tree, lastSyncAt: new Date().toISOString() });
        state.shares.push(entry);
        return summary(entry, tree.title);
      });
    },

    // Sync every shared goal once. Errors are kept per goal and shown in status.
    async sync() {
      return withState(async state => {
        for (const entry of [...state.shares]) {
          try { await syncEntry(state, entry); }
          catch (error) { entry.error = errorMessage(error); }
        }
        return { synced: state.shares.length };
      });
    },

    // Sets the relay for new shares (existing shares keep theirs). An empty value goes
    // back to the default.
    async setRelay(address?: string) {
      return withState(async state => {
        if (address) state.relay = relayUrl(address);
        else delete state.relay;
        return { relay: currentRelay(state), default: DEFAULT_RELAY_URL || null };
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
