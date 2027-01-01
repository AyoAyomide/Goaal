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
import { CALL_PATH, isForAgents, MCP_PATH, ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { addShareRoutes } from '../routes/shareRoutes.ts';
import { answerMcp } from '../tools/mcp.ts';
import { agentOf } from '../shared/known-agents.ts';
import { answerCommand } from '../tools/commands.ts';
import { attachBytesToTask } from '../tools/attachment-tools.ts';
import { mayOnlyWrite, noRead, noWrite, onlyIds, hiddenError, ownerOnly } from '../tools/rights.ts';
import type { Rights } from '../tools/rights.ts';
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
import { answering, createGoalMoves } from './goal-move.ts';
import type { RemoteMoves } from './goal-move.ts';
import { createHistory } from './history.ts';
import { ALONE, viewChats, viewGoals } from './person-view.ts';
import type { PersonTeams } from './person-view.ts';
import { createShardRepository } from './shard-repository.ts';
import type { Hooks, ShardRepository } from './shard-repository.ts';
import type { ChatTables } from './sqlite/chat-tables.ts';
import type { ShareTables } from './sqlite/share-tables.ts';
import type { ArrivalTables } from './sqlite/arrival-tables.ts';
import type { Access, Who } from './sqlite/control-tables.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createMoveTables } from './sqlite/move-tables.ts';
import type { MoveTables } from './sqlite/move-tables.ts';
import { createShardTables } from './sqlite/shard-tables.ts';
import { createWorkspaceFiles } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface Shard extends MoveTables, RemoteMoves {
  addWorkspace(workspaceId: string): void;
  dropUnused(workspaceId: string): boolean;
  closeSample(workspaceId: string): boolean;
  reopenSample(workspaceId: string): void;
  closeEmpty(workspaceId: string): boolean;
  countGoals(workspaceId: string): number;
  // `shared`: some are shared by code, and those can't move.
  goalList(workspaceId: string): { ids: string[]; shared: boolean };
  // The key of someone's AI agents ended, so they are not connected anymore. `personId`: not for the owner.
  disconnectAgents(workspaceId: string, personId?: string): void;
  // Removes everything of a workspace, files too. It can stop anywhere, and be run again.
  deleteWorkspace(workspaceId: string): Promise<void>;
  // Answers a goal, file, chat or share route, an AI agent, or the goaal command.
  // `who` asks, for what they do later: see askedBy.
  answer(access: Access, request: Request, who?: Who): Promise<Response>;
  // Who made a single-use file upload link with create_attachment_upload. Null: it does not work, or not anymore.
  askedBy(token: string): { who?: Who; workspaceId: string } | null;
  // Completes it. `access`: what this person may do now.
  upload(token: string, request: Request, access: Access): Promise<Response>;
  // The tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // To run once a day. Removes goals that were deleted long ago, and then the files that nothing uses.
  cleanUp(now?: number): Promise<void>;
  // Moves earlier versions to files, some time after they were made. True: there is more to do.
  storeHistory(): Promise<boolean>;
}

// What only a server that has the database itself can use: a function can't travel to another one.
export interface LocalShard extends Shard {
  use<T>(access: Access, action: (place: Place) => Promise<T>): Promise<T>;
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
interface ShardPlace extends Place { repository: ShardRepository; shareTables: ShareTables; arrivals: ArrivalTables; teams: PersonTeams; agentsOf(personId: string): Agents }

export function rightsOf({ role, may, limit }: Access): Rights {
  const person = role === 'owner' ? { owner: true, read: true, write: true } : { owner: false, read: may?.read === true, write: may?.write === true };
  if (!limit || (limit.read && limit.write)) return person;
  const limited = { owner: person.owner, read: person.read && !limit.read, write: person.write && !limit.write };
  return { owner: false, read: person.read && limit.read, write: person.write && limit.write, limited };
}

// The place as this person sees it: see person-view.ts. Without a word from the control database about who they are, someone
// who is not the owner gets nothing.
function placeOf(place: ShardPlace, access: Access): Place {
  const { everyone, role } = access;
  const rights = rightsOf(access);
  const { owner, read, write } = rights;
  if ((role !== 'owner' && !everyone) || !(read || write)) throw noRead(rights);
  // Also alone, or someone could prepare what looks like the words of a person who comes later.
  const repository = viewGoals(place.repository, everyone ?? ALONE, rights);
  const seen: Place = {
    repository, chats: everyone ? viewChats(place.chats, repository, everyone, place.teams) : { ...place.chats, workspace: repository },
    shares: place.shares, agents: role === 'owner' ? place.agents : place.agentsOf(everyone!.me), changes: place.changes,
  };
  if (owner) return seen;
  // Whoever has the invite of a shared goal can change it, and pass it on.
  const refuse = async (): Promise<never> => { throw ownerOnly('share goals by code', rights); };
  const others = { ...seen, shares: Object.fromEntries(Object.keys(place.shares).map(name => [name, refuse])) as unknown as Shares };
  return write ? others : readOnly(others, rights);
}

// Checked before anything else is done. Null: they may.
function refusalFor(access: Access, { method }: Request, path: string): RefusedError | null {
  const rights = rightsOf(access);
  const { owner, read, write } = rights;
  if (owner) return null;
  if (path === ROUTE_PREFIX + routePath.shares) return ownerOnly('share goals by code', rights);
  // Whoever may only write uses tools: these routes all show goals, also when they save something.
  if (!read) return noRead(rights);
  return method === 'GET' || write ? null : noWrite(rights);
}

// Tools check this too: see tools/rights.ts. This is so that no tool can forget it.
function readOnly({ repository, chats, shares, agents, changes }: Place, rights: Rights): Place {
  const refuse = async (): Promise<never> => { throw noWrite(rights); };
  const workspace = { ...repository, update: refuse, compareAndSwap: refuse, restoreGoal: refuse, attachments: { ...repository.attachments, save: refuse } };
  return { repository: workspace, chats: { ...chats, workspace, change: refuse }, shares, agents, changes };
}

export function createShard(database: SqlDatabase, { limits, guests, kept, agents: agentLimits, maxBodyBytes, relay, shareSync, maxShareBytes, uploadLinks }: Settings, contents: FileContents, copies: Hooks = {}): LocalShard {
  const tables = createShardTables(database, kept);
  const history = createHistory(tables.history, contents, copies.oldestBackup);
  const uploadTickets = createUploadTicketStore(uploadLinks);
  const routes = createRouter<ShareEnv>();
  addGoalRoutes(routes as unknown as Routes<GoalEnv>, { maxBodyBytes, logger: privateLogger });
  addFileRoutes(routes as unknown as Routes<GoalEnv>, { logger: privateLogger });
  addChatRoutes(routes as unknown as Routes<ChatEnv>, { logger: privateLogger });
  addShareRoutes(routes);

  // Kept only while someone uses it. These do one change at a time, so everyone who uses a workspace at
  // the same moment must have the same ones.
  const inUse = new Map<string, { place: ShardPlace; users: number; limits: GoalLimits }>();

  function open(workspaceId: string, limits: GoalLimits): ShardPlace {
    const { files, chats: chatTables, shares: shareTables, agents, agentsOf, teams, arrivals, ...goals } = tables.workspace(workspaceId, limits);
    const repository = createShardRepository(goals, createWorkspaceFiles(workspaceId, files, contents, limits), { limits, kept }, copies);
    const chats = createShardChats(repository, chatTables);
    return {
      repository, chats, shareTables, arrivals, teams,
      agents: createAgents(agents, agentLimits),
      agentsOf: personId => createAgents(agentsOf(personId), agentLimits),
      shares: createShardShares(repository, chats, shareTables, { relay, maxBytes: maxShareBytes, fetch: copies.relayFetch?.(workspaceId) }),
      changes: () => ({ revision: goals.goals.revision(), chats: chatTables.changes() }),
    };
  }

  async function hold<T>(workspaceId: string, action: (place: ShardPlace) => Promise<T>, most?: GoalLimits): Promise<T> {
    let entry = inUse.get(workspaceId);
    if (!entry) {
      const own = { ...limits, folders: 0 };
      inUse.set(workspaceId, entry = { place: open(workspaceId, own), users: 0, limits: own });
    }
    // Of the last request: the clean-up does not know whose workspace it is, and a guest can sign in.
    if (most) Object.assign(entry.limits, most);
    entry.users++;
    try { return await action(entry.place); }
    finally { if (!--entry.users) inUse.delete(workspaceId); }
  }
  const limitsOf = ({ guest, folders }: Access): GoalLimits => ({ ...(guest ? guests.limits : limits), ...(folders ? {} : { folders: 0 }) });
  const use = <T>(access: Access, action: (place: Place) => Promise<T>): Promise<T> => hold(access.workspaceId, async place => action(placeOf(place, access)), limitsOf(access));
  const moves = createMoveTables(database);
  // The gateway checked who owns the one place and may write in the other.
  const goalMoves = answering(createGoalMoves((access, action) => hold(access.workspaceId, async place => action(place), limitsOf(access)), workspaceId => tables.workspace(workspaceId, limits).arrivals, contents), privateLogger);

  // Shared goals are synced while someone uses the workspace: before they read, at most every `shareSync`, and after they
  // changed something. Nobody misses anything in between, because a relay keeps what the others sent.
  const synced = new Map<string, number>();
  const syncInBackground = (access: Access, onlyChanges: boolean): Promise<unknown> => hold(access.workspaceId, async ({ shares }) =>
    shares.sync(onlyChanges ? { ifChanged: (await shares.connections()).map(({ shareId }) => shareId) } : undefined))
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

  async function answerAgent(access: Access, request: Request, who?: Who): Promise<Response> {
    // Goaal never sends anything by itself, so there is no stream to listen to. One would keep this shard awake.
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const url = new URL(request.url);
    const shardId = request.headers.get('goaal-shard') || undefined;
    const createUpload = ({ targetId, name, addedBy, maxFileBytes }: { targetId: string; name: string; addedBy?: string; maxFileBytes: number }) => {
      const { token, expiresAt } = uploadTickets.create({ workspaceId: access.workspaceId, ...(who ? { who } : {}), targetId, name, addedBy, maxFileBytes }, shardId);
      return { uploadUrl: `${url.origin}/api/attachments/upload/${token}`, expiresAt: new Date(expiresAt).toISOString(), maxBytes: maxFileBytes };
    };
    const callLimit = Math.max(maxBodyBytes, Math.ceil(limits.maxFileBytes * 4 / 3) + 64 * 1024);
    const rights = { rights: rightsOf(access), place: { id: access.workspaceId, name: access.name || 'Drafts' } };
    if (url.pathname === CALL_PATH) return withShares(access, true, async place => Response.json(await answerCommand({ ...place, ...rights, ...(access.app ? { agent: agentOf(access.app) } : {}), maxFileBytes: limits.maxFileBytes, createUpload }, request, callLimit)));
    const body = await readBytes(request, maxBodyBytes);
    if (!body) return Echo.Error(413, `This is larger than ${maxBodyBytes / 1024 / 1024} MB.`);
    return withShares(access, true, place => answerMcp({ ...place, ...rights, maxFileBytes: limits.maxFileBytes, createUpload }, new Request(request.url, { method: 'POST', headers: request.headers, body }), String(API_VERSION), access.app));
  }

  async function upload(token: string, request: Request, access: Access): Promise<Response> {
    if (request.method !== 'PUT') return new Response(null, { status: 405, headers: { Allow: 'PUT' } });
    const ticket = uploadTickets.consume(token);
    if (!ticket || ticket.workspaceId !== access.workspaceId) return Echo.Error(404, 'This upload link has expired or was already used.');
    const rights = rightsOf(access);
    if (!rights.write) {
      const { status, message, code } = noWrite(rights);
      return Echo.Error(status, message, code);
    }
    const bytes = await readBytes(request, ticket.maxFileBytes);
    if (!bytes) return Echo.Error(413, `File is too large (${formatBytes(ticket.maxFileBytes)} maximum).`);
    try {
      const result = await withShares(access, false, ({ repository }) =>
        attachBytesToTask(repository, { targetId: ticket.targetId, name: ticket.name, bytes, addedBy: ticket.addedBy, maxFileBytes: ticket.maxFileBytes }));
      return Echo.Passed(mayOnlyWrite(rights) ? onlyIds(result) : result);
    } catch (thrown) {
      const error = mayOnlyWrite(rights) ? hiddenError(thrown) : thrown;
      if (error instanceof RefusedError) return Echo.Error(error.status, error.message, error.code);
      return Echo.Error(400, error instanceof Error ? error.message : 'Could not attach file.');
    }
  }

  return {
    ...moves,
    ...goalMoves,
    use,
    addWorkspace: tables.addWorkspace,
    dropUnused: tables.dropUnused,
    closeSample: tables.closeSample,
    reopenSample: tables.reopenSample,
    closeEmpty: tables.closeEmpty,
    countGoals: tables.countGoals,
    goalList: workspaceId => ({ ids: tables.goalIds(workspaceId), shared: tables.workspace(workspaceId).shares.read().shares.length > 0 }),
    disconnectAgents(workspaceId, personId) {
      const { agents, agentsOf } = tables.workspace(workspaceId);
      (personId === undefined ? agents : agentsOf(personId)).disconnect();
    },
    async deleteWorkspace(workspaceId) {
      // The others keep their copy, and see that it is not shared anymore.
      if (relay) await hold(workspaceId, async ({ shares, shareTables }) => { if (shareTables.any()) await shares.endAll(); }).catch(() => {});
      synced.delete(workspaceId);
      // After what is being saved now, so that no file is stored behind it.
      await hold(workspaceId, ({ repository }) => repository.inOrder(() => tables.closeWorkspace(workspaceId)));
      await history.settled();
      await contents.deleteAll(workspaceId);
      moves.dropWorkspace(workspaceId, Number.MAX_SAFE_INTEGER);
    },
    async answer(access, request, who) {
      const path = new URL(request.url).pathname;
      if (isForAgents(path)) return answerAgent(access, request, who);
      const refusal = refusalFor(access, request, path);
      if (refusal) return Echo.Error(refusal.status, refusal.message, refusal.code);
      return withShares(access, request.method === 'GET', async ({ repository, chats, shares, agents }) => routes.fetch(request, bindings<ShareEnv>({ repository, chats, shares, agents, maxFileBytes: limits.maxFileBytes, inOrder: action => action() }, { trusted: true })));
    },
    askedBy(token) {
      const ticket = uploadTickets.look(token);
      return ticket && { workspaceId: ticket.workspaceId, ...(ticket.who ? { who: ticket.who } : {}) };
    },
    upload,
    callTool: (access, name, args = {}) => withShares(access, true, async place => {
      try {
        return { result: JSON.stringify(await runTool({ ...place, rights: rightsOf(access), place: { id: access.workspaceId, name: access.name || 'Drafts' }, maxFileBytes: limits.maxFileBytes }, name, args)) };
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
