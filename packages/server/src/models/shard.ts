// One shard, as the gateway uses it. The same on Node.js (node/databases.ts) and on Cloudflare
// (cloudflare/index.ts). Everything asked of it names a workspace and a role that the gateway has checked.
import type { GoalLimits, Settings } from '../config.ts';
import { API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import { addChatRoutes } from '../routes/chatRoutes.ts';
import { addFileRoutes } from '../routes/fileRoutes.ts';
import { addGoalRoutes } from '../routes/goalRoutes.ts';
import { bindings, createRouter } from '../routes/router.ts';
import type { Routes } from '../routes/router.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { CALL_PATH, isForAgents, MCP_PATH } from '../routes/path.ts';
import { addShareRoutes } from '../routes/shareRoutes.ts';
import { answerMcp } from '../tools/mcp.ts';
import { agentOf } from '../shared/known-agents.ts';
import { answerCommand } from '../tools/commands.ts';
import { attachBytesToTask } from '../tools/attachment-tools.ts';
import { runTool } from '../tools/run-tool.ts';
import Echo from '../helpers/@response.ts';
import { createUploadTicketStore } from './upload-tickets.ts';
import { formatBytes } from '../shared/attachments.ts';
import type { ChatEnv, GoalEnv, ShareEnv } from '../types/_interface.ts';
import { createAgents } from './agents.ts';
import type { Agents } from './agents.ts';
import type { ChatRepository } from './chat-repository.ts';
import type { GoalRepository } from './goal-rules.ts';
import { createShardChats } from './shard-chats.ts';
import { createShardShares } from './shard-shares.ts';
import type { Shares } from './shares.ts';
import { createHistory } from './history.ts';
import { CLOSED, createNews } from './news.ts';
import type { NewsState, Tab, TabInfo, Tabs } from './news.ts';
import { createShardRepository } from './shard-repository.ts';
import type { Hooks, ShardRepository } from './shard-repository.ts';
import type { ChatTables } from './sqlite/chat-tables.ts';
import { findShareCode } from './sqlite/share-tables.ts';
import type { ShareTables } from './sqlite/share-tables.ts';
import type { Access } from './sqlite/control-tables.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createMoveTables } from './sqlite/move-tables.ts';
import type { MoveTables } from './sqlite/move-tables.ts';
import { createShardTables } from './sqlite/shard-tables.ts';
import { createWorkspaceFiles } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface Shard extends MoveTables {
  addWorkspace(workspaceId: string): void;
  dropUnused(workspaceId: string): boolean;
  hasGoals(workspaceId: string): boolean;
  // The key of its AI agents ended, so they are not connected anymore.
  disconnectAgents(workspaceId: string): void;
  // Removes everything of a workspace, files too. It can stop anywhere, and be run again.
  deleteWorkspace(workspaceId: string): Promise<void>;
  // Answers a goal, file, chat or share route, an AI agent, or the goaal command.
  answer(access: Access, request: Request): Promise<Response>;
  // Completes a single-use file upload link created by create_attachment_upload.
  upload(token: string, request: Request): Promise<Response>;
  // The tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // To run once a day. Removes goals that were deleted long ago, and then the files that nothing uses.
  cleanUp(now?: number): Promise<void>;
  // Opens a socket that tells a page about changes (models/news.ts). `until`: when its sign-in ends.
  listen(access: Access, shardId: string, until?: number): Response;
  // Closes these sockets, because who may use the workspace changed. Whoever still may connects again.
  closeTabs(workspaceId: string): void;
  // The relay says that others changed shared goals, or that the members of some did. Unknown codes are left out.
  sharesChanged(goals: string[], members: string[]): void;
  // Moves earlier versions to files, some time after they were made. True: there is more to do.
  storeHistory(): Promise<boolean>;
}

// What only a server that has the database itself can use: a function can't travel to another one.
export interface LocalShard extends Shard {
  use<T>(access: Access, action: (place: Place) => Promise<T>): Promise<T>;
}

// What the platform calls when a page sent something, or left.
export interface SocketShard {
  heard(tab: Tab, text: string): void;
  closed(info: TabInfo): void;
}

// How long a request waits for news of shared goals, in milliseconds.
const SYNC_WAIT = 3000;

// What a request works on.
export interface Place {
  repository: GoalRepository;
  chats: ChatRepository;
  shares: Shares;
  agents: Agents;
  // Numbers that rise with every save, for whoever waits for changes.
  changes(): { revision: number; chats: ReturnType<ChatTables['changes']> };
}
// Whose shared goals are synced, and with which limits.
type Asker = Pick<Access, 'workspaceId' | 'guest'>;
interface ShardPlace extends Place { repository: ShardRepository; shareTables: ShareTables }

function readOnly({ repository, chats, shares, agents, changes }: Place): Place {
  const refuse = async (): Promise<never> => { throw new RefusedError(403, 'You can look at these goals, but not change them.'); };
  const workspace = { ...repository, update: refuse, compareAndSwap: refuse, restoreGoal: refuse, attachments: { ...repository.attachments, save: refuse } };
  return { repository: workspace, chats: { ...chats, workspace, change: refuse },
    // Even to look: whoever has the invite can change the goal.
    shares: Object.fromEntries(Object.keys(shares).map(name => [name, refuse])) as unknown as Shares, agents, changes };
}

export function createShard(database: SqlDatabase, { limits, guests, kept, agents: agentLimits, maxBodyBytes, relay, shareSync, maxShareBytes, news: newsLimits }: Settings, contents: FileContents, copies: Hooks & { tabs?: Tabs } = {}): LocalShard & SocketShard {
  const tables = createShardTables(database, kept);
  const history = createHistory(tables.history, contents, copies.oldestBackup);
  const uploadTickets = createUploadTicketStore();
  const routes = createRouter<ShareEnv>();
  addGoalRoutes(routes as unknown as Routes<GoalEnv>, { maxBodyBytes, logger: privateLogger });
  addFileRoutes(routes as unknown as Routes<GoalEnv>, { logger: privateLogger });
  addChatRoutes(routes as unknown as Routes<ChatEnv>, { logger: privateLogger });
  addShareRoutes(routes);

  const { tabs } = copies;
  const news = tabs && newsLimits && createNews(tabs, newsLimits);

  // Kept only while someone uses it. These do one change at a time, so everyone who uses a workspace at
  // the same moment must have the same ones.
  const inUse = new Map<string, { place: ShardPlace; users: number; limits: GoalLimits }>();

  function open(workspaceId: string, limits: GoalLimits): ShardPlace {
    const { files, chats: chatTables, shares: shareTables, agents, ...goals } = tables.workspace(workspaceId, limits);
    const repository = createShardRepository(goals, createWorkspaceFiles(workspaceId, files, contents, limits), { limits, kept }, copies);
    const chats = createShardChats(repository, chatTables);
    return {
      repository, chats, shareTables,
      agents: createAgents(agents, agentLimits),
      shares: createShardShares(repository, chats, shareTables, { relay, maxBytes: maxShareBytes, fetch: copies.relayFetch?.(workspaceId),
        ...(news ? { follow: shareId => { const [tab] = tabs.of(workspaceId); return tab ? shareTables.code(shareId, tab.info.shardId) : null; } } : {}) }),
      changes: () => ({ revision: goals.goals.revision(), chats: chatTables.changes() }),
    };
  }

  async function hold<T>(workspaceId: string, action: (place: ShardPlace) => Promise<T>, most?: GoalLimits): Promise<T> {
    let entry = inUse.get(workspaceId);
    if (!entry) {
      const own = { ...limits };
      inUse.set(workspaceId, entry = { place: open(workspaceId, own), users: 0, limits: own });
    }
    // Of the last request: the clean-up does not know whose workspace it is, and a guest can sign in.
    if (most) Object.assign(entry.limits, most);
    entry.users++;
    try { return await action(entry.place); }
    finally {
      if (!--entry.users) inUse.delete(workspaceId);
      // Everything that changes goals, chats or shares comes through here. Not telling it must not fail what was done.
      try { news?.changed(workspaceId, () => stateOf(entry.place)); } catch { /* It moves or is deleted now. */ }
    }
  }
  const stateOf = ({ changes, shareTables }: ShardPlace): NewsState => {
    const { revision, chats } = changes();
    return { goals: revision, chats: Object.fromEntries(chats.map(({ goalId, saves }) => [goalId, saves])), sharing: relay ? shareTables.stamp() : '' };
  };
  const limitsOf = ({ guest }: { guest?: true }): GoalLimits => guest ? guests.limits : limits;
  const use = <T>(access: Access, action: (place: Place) => Promise<T>): Promise<T> =>
    hold(access.workspaceId, place => action(access.role === 'viewer' ? readOnly(place) : place), limitsOf(access));
  const moves = createMoveTables(database);

  // Shared goals are synced while someone uses the workspace: before they read, at most every `shareSync`, and after they
  // changed something. Nobody misses anything in between, because a relay keeps what the others sent.
  const synced = new Map<string, number>();
  const syncInBackground = (access: Asker, onlyChanges: boolean): Promise<unknown> => hold(access.workspaceId, async ({ shares }) =>
    shares.sync(onlyChanges ? { ifChanged: (await shares.connections()).map(({ shareId }) => shareId) } : undefined), limitsOf(access))
    .catch(error => { privateLogger.error('Goaal could not sync shared goals', error); });
  async function withShares<T>(access: Access, reads: boolean, action: (place: Place) => Promise<T>): Promise<T> {
    const { workspaceId } = access;
    const isDue = (): boolean => Date.now() - (synced.get(workspaceId) ?? 0) >= shareSync;
    return use(access, async place => {
      const { shareTables } = inUse.get(workspaceId)!.place;
      if (relay && reads && isDue() && shareTables.any()) {
        synced.set(workspaceId, Date.now());
        // A slow relay must not hide the goals: it then goes on behind the answer.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([syncInBackground(access, false), new Promise(done => { timer = setTimeout(done, SYNC_WAIT); })]);
        clearTimeout(timer);
      }
      const state = (): string => { try { return JSON.stringify(place.changes()); } catch { return ''; } };
      const before = state();
      try { return await action(place); }
      finally { if (relay && shareTables.any() && state() !== before) void syncInBackground(access, true); }
    });
  }

  // While someone looks: asks the relay for news, and says that they are here.
  function followShares(access: Asker): void {
    if (!relay) return;
    void hold(access.workspaceId, async ({ shareTables }) => {
      if (!shareTables.any()) return;
      synced.set(access.workspaceId, Date.now());
      await syncInBackground(access, false);
    }, limitsOf(access)).catch(() => { /* The goals moved or were deleted. */ });
  }

  async function answerAgent(access: Access, request: Request): Promise<Response> {
    // Goaal never sends anything by itself, so there is no stream to listen to. One would keep this shard awake.
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const url = new URL(request.url);
    const shardId = request.headers.get('goaal-shard') || undefined;
    const createUpload = ({ targetId, name, addedBy, maxFileBytes }: { targetId: string; name: string; addedBy?: string; maxFileBytes: number }) => {
      const { token, expiresAt } = uploadTickets.create({ workspaceId: access.workspaceId, ...(access.guest ? { guest: true } : {}), targetId, name, addedBy, maxFileBytes }, shardId);
      return { uploadUrl: `${url.origin}/api/attachments/upload/${token}`, expiresAt: new Date(expiresAt).toISOString(), maxBytes: maxFileBytes };
    };
    const callLimit = Math.max(maxBodyBytes, Math.ceil(limits.maxFileBytes * 4 / 3) + 64 * 1024);
    if (url.pathname === CALL_PATH) return withShares(access, true, async place => Response.json(await answerCommand({ ...place, ...(access.app ? { agent: agentOf(access.app) } : {}), maxFileBytes: limits.maxFileBytes, createUpload }, request, callLimit)));
    const body = await readBytes(request, maxBodyBytes);
    if (!body) throw new RefusedError(413, `This is larger than ${maxBodyBytes / 1024 / 1024} MB.`);
    return withShares(access, true, place => answerMcp({ ...place, maxFileBytes: limits.maxFileBytes, createUpload }, new Request(request.url, { method: 'POST', headers: request.headers, body }), String(API_VERSION), access.app));
  }

  async function upload(token: string, request: Request): Promise<Response> {
    if (request.method !== 'PUT') return new Response(null, { status: 405, headers: { Allow: 'PUT' } });
    const ticket = uploadTickets.consume(token);
    if (!ticket) return Echo.Error(404, 'This upload link has expired or was already used.');
    const bytes = await readBytes(request, ticket.maxFileBytes);
    if (!bytes) return Echo.Error(413, `File is too large (${formatBytes(ticket.maxFileBytes)} maximum).`);
    try {
      const result = await withShares({ workspaceId: ticket.workspaceId, role: 'owner', ...(ticket.guest ? { guest: true } : {}) }, false, ({ repository }) =>
        attachBytesToTask(repository, { targetId: ticket.targetId, name: ticket.name, bytes, addedBy: ticket.addedBy, maxFileBytes: ticket.maxFileBytes }));
      return Echo.Passed(result);
    } catch (error) {
      if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
      return Echo.Error(400, error instanceof Error ? error.message : 'Could not attach file.');
    }
  }

  return {
    ...moves,
    use,
    addWorkspace: tables.addWorkspace,
    dropUnused(workspaceId) {
      const isDropped = tables.dropUnused(workspaceId);
      if (isDropped) news?.close(workspaceId);
      return isDropped;
    },
    // The page connects again, and then to the shard where the goals are.
    holdWorkspace(workspaceId, run) {
      const isHeld = moves.holdWorkspace(workspaceId, run);
      if (isHeld) news?.close(workspaceId);
      return isHeld;
    },
    hasGoals: tables.hasGoals,
    listen(access, shardId, until) {
      const { workspaceId, guest } = access;
      if (!news) return Echo.Error(404, 'Not found.');
      try {
        const place = inUse.get(workspaceId)?.place ?? open(workspaceId, { ...limits });
        return news.listen({ workspaceId, shardId, ...(guest ? { guest } : {}) }, until, stateOf(place), () => followShares(access));
      } catch (error) {
        // On Cloudflare, an error loses its status on the way out of the shard.
        if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
        throw error;
      }
    },
    heard(tab, text) {
      const { workspaceId } = tab.info;
      if (text !== 'look') return tab.close(CLOSED.unexpected, 'unexpected message');
      void hold(workspaceId, async place => { if (news?.look(tab, () => stateOf(place))) followShares(tab.info); }).catch(() => tab.close(CLOSED.ended, 'connect again'));
    },
    // After the last one the relay hears that nobody looks anymore.
    closed(info) { if (!tabs?.of(info.workspaceId).length) followShares(info); },
    closeTabs: workspaceId => news?.close(workspaceId),
    sharesChanged(goals, members) {
      const found = (codes: string[], isMembers: boolean) => codes.flatMap(code => findShareCode(database, code, isMembers) ?? []);
      for (const { workspaceId } of found(members, true)) void hold(workspaceId, async () => {}).catch(() => { /* The goals moved or were deleted. */ });
      for (const { workspaceId, shareId } of found(goals, false)) {
        // Without an open page, the next one that opens asks the relay itself.
        const tab = tabs?.of(workspaceId)[0];
        if (!tab) { synced.delete(workspaceId); continue; }
        void hold(workspaceId, ({ shares }) => shares.sync({ full: [shareId] }), limitsOf(tab.info)).catch(error => { privateLogger.error('Goaal could not sync shared goals', error); });
      }
    },
    disconnectAgents: workspaceId => tables.workspace(workspaceId).agents.disconnect(),
    async deleteWorkspace(workspaceId) {
      // The others keep their copy, and see that it is not shared anymore.
      if (relay) await hold(workspaceId, async ({ shares, shareTables }) => { if (shareTables.any()) await shares.endAll(); }).catch(() => {});
      synced.delete(workspaceId);
      // After what is being saved now, so that no file is stored behind it.
      await hold(workspaceId, ({ repository }) => repository.inOrder(() => tables.closeWorkspace(workspaceId)));
      news?.close(workspaceId);
      await history.settled();
      await contents.deleteAll(workspaceId);
      moves.dropWorkspace(workspaceId, Number.MAX_SAFE_INTEGER);
    },
    answer: (access, request) => isForAgents(new URL(request.url).pathname)
      ? answerAgent(access, request)
      : withShares(access, request.method === 'GET', async ({ repository, chats, shares, agents }) => routes.fetch(request, bindings<ShareEnv>({ repository, chats, shares, agents, maxFileBytes: limits.maxFileBytes, inOrder: action => action() }, { trusted: true }))),
    upload,
    callTool: (access, name, args = {}) => withShares(access, true, async place => {
      try {
        return { result: JSON.stringify(await runTool({ ...place, maxFileBytes: limits.maxFileBytes }, name, args)) };
      } catch (error) { return { error: (error as Error).message }; }
    }),
    storeHistory: history.store,
    async cleanUp(now = Date.now()) {
      tables.removeOldGoals(now);
      let failed: unknown;
      for (const workspaceId of tables.withFiles()) await hold(workspaceId, ({ repository }) => repository.removeUnusedFiles(now)).catch(error => { failed ??= error; });
      if (failed) throw failed;
    },
  };
}
