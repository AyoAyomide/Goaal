// Starts the server on Cloudflare Workers. The control database and each shard are a Durable Object with
// its own SQLite database. Only this Worker can reach them, through models/gateway.ts.
import { createHash } from 'node:crypto';
import { DurableObject } from 'cloudflare:workers';
import type { AppEnv } from '../access/this-computer.ts';
import { createApp } from '../app.ts';
import { readSettings } from '../config.ts';
import type { SettingName, Settings } from '../config.ts';
import Echo from '../helpers/@response.ts';
import { createGateway } from '../models/gateway.ts';
import type { RemoteMoves } from '../models/goal-move.ts';
import { createShard } from '../models/shard.ts';
import type { Shard, SocketShard, ToolAnswer } from '../models/shard.ts';
import { createControlTables, createUserKeyResolver } from '../models/sqlite/control-tables.ts';
import type { Access, Account, ControlTables, Identity, KeepGuest, Move, Place, Who } from '../models/sqlite/control-tables.ts';
import type { AskingApp, ConnectedApp, TokenPair } from '../models/sqlite/app-tables.ts';
import type { ConnectionAccess } from '../models/sqlite/connection-tables.ts';
import type { PageCheck, PagePlace, RowPage } from '../models/sqlite/move-tables.ts';
import type { May, No, People, WorkspaceRow } from '../models/sqlite/people-tables.ts';
import type { SocketTicket } from '../models/sqlite/socket-tables.ts';
import type { FileContents } from '../models/workspace-files.ts';
import { createBucket } from './bucket.ts';
import { openDatabase } from './database.ts';
import { createTabs, tabOf } from './tabs.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// The bindings and vars of wrangler.jsonc.
export interface WorkerEnv extends Partial<Record<SettingName, string>> {
  CONTROL: DurableObjectNamespace<ControlDatabase>;
  SHARDS: DurableObjectNamespace<ShardDatabase>;
  FILES?: R2Bucket;
  // The relay for shared goals, when it runs in the same account. Without it, the server asks GOAAL_RELAY_URL itself.
  RELAY?: Fetcher;
  REQUEST_LIMITER?: RateLimit;
  APP_LIMITER?: RateLimit;
  USER_LIMITER?: RateLimit;
}

function filesOf({ FILES }: WorkerEnv, { files }: Settings): FileContents {
  if (files !== 'r2' || !FILES) throw new Error('Set GOAAL_FILES=r2, and add an R2 bucket with the binding FILES.');
  return createBucket(FILES);
}

// Sees to it that alarm() runs within this time.
async function wakeWithin(storage: DurableObjectStorage, time: number): Promise<void> {
  const alarm = await storage.getAlarm();
  if (alarm === null || alarm > Date.now() + time) await storage.setAlarm(Date.now() + time);
}

export class ControlDatabase extends DurableObject<WorkerEnv> {
  private readonly tables: ControlTables;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.tables = createControlTables(openDatabase(ctx.storage), readSettings(env));
  }

  find(who: Who, workspaceId?: string): Place { return this.tables.find(who, workspaceId); }
  userIdOf(tokenHash: string): string | null { return this.tables.userIdOf(tokenHash); }
  account(who: Who): Account { return this.tables.account(who); }
  agentsSince(who: Who): number | null { return this.tables.agentsSince(who); }
  setAgents(who: Who, tokenHash: string | null): void { this.tables.setAgents(who, tokenHash); }
  addTicket(ticketHash: string, ticket: SocketTicket): void { this.tables.addTicket(ticketHash, ticket); }
  useTicket(ticketHash: string): SocketTicket | null { return this.tables.useTicket(ticketHash); }
  apps(who: Who): ConnectedApp[] { return this.tables.apps(who); }
  addCode(who: Who, workspaceId: string, codeHash: string, app: AskingApp): 'ended' | 'full' | null { return this.tables.addCode(who, workspaceId, codeHash, app); }
  endApps(who: Who, id?: string): void { this.tables.endApps(who, id); }
  useCode(codeHash: string, pair: TokenPair): boolean { return this.tables.useCode(codeHash, pair); }
  renewApp(renewHash: string, clientHash: string, pair: TokenPair): boolean { return this.tables.renewApp(renewHash, clientHash, pair); }
  shardForNew(): string { return this.tables.shardForNew(); }
  add(identity: Identity, workspaceId: string, shardId: string): boolean { return this.tables.add(identity, workspaceId, shardId); }

  // Workspaces and the people in them: see models/sqlite/people-tables.ts.
  workspaces(who: Who): WorkspaceRow[] { return this.tables.workspaces(who); }
  makeWorkspace(who: Who, workspaceId: string, shardId: string, name: string): No | 'ended' | null { return this.tables.makeWorkspace(who, workspaceId, shardId, name); }
  renameWorkspace(who: Who, workspaceId: string, name: string): No | 'ended' | null { return this.tables.renameWorkspace(who, workspaceId, name); }
  async closeWorkspace(who: Who, workspaceId: string, name: string): Promise<{ shardId: string } | No | 'ended'> {
    // To clear it later if that does not work now.
    await wakeWithin(this.ctx.storage, DAY);
    return this.tables.closeWorkspace(who, workspaceId, name);
  }
  people(who: Who, workspaceId: string): People | No | 'ended' { return this.tables.people(who, workspaceId); }
  setPerson(who: Who, workspaceId: string, personId: string, change: Partial<May> & { name?: string }): No | 'ended' | null { return this.tables.setPerson(who, workspaceId, personId, change); }
  removePerson(who: Who, workspaceId: string, personId: string): No | 'ended' | null { return this.tables.removePerson(who, workspaceId, personId); }
  invite(who: Who, workspaceId: string, codeHash: string, may: May, name: string): { id: string; expiresAt: number } | No | 'ended' { return this.tables.invite(who, workspaceId, codeHash, may, name); }
  endInvite(who: Who, workspaceId: string, inviteId: string): No | 'ended' | null { return this.tables.endInvite(who, workspaceId, inviteId); }
  isShared(workspaceId: string): boolean { return this.tables.isShared(workspaceId); }
  connections(who: Who, workspaceId: string): ConnectionAccess[] { return this.tables.connections(who, workspaceId); }
  setConnection(who: Who, workspaceId: string, connectionId: string, may: May): No | 'ended' | null { return this.tables.setConnection(who, workspaceId, connectionId, may); }
  look(codeHash: string): ReturnType<ControlTables['look']> { return this.tables.look(codeHash); }
  accept(who: Who, codeHash: string, name: string): { workspaceId: string } | No | 'ended' { return this.tables.accept(who, codeHash, name); }

  countGuest(address: string): 'off' | 'too-many' | null { return this.tables.countGuest(address); }
  async addGuest(tokenHash: string, workspaceId: string, shardId: string): Promise<number> {
    await wakeWithin(this.ctx.storage, DAY);
    return this.tables.addGuest(tokenHash, workspaceId, shardId);
  }
  keepGuest(identity: Identity, tokenHash: string, how: KeepGuest): ReturnType<ControlTables['keepGuest']> { return this.tables.keepGuest(identity, tokenHash, how); }
  closeGuests(count: number): { workspaceId: string; shardId: string }[] { return this.tables.closeGuests(count); }
  removeWorkspace(workspaceId: string): void { this.tables.removeWorkspace(workspaceId); }
  removeUnused(workspaceId: string): void { this.tables.removeUnused(workspaceId); }
  hasGuests(): boolean { return this.tables.hasGuests(); }
  closeGuest(tokenHash: string): { workspaceId: string; shardId: string }[] | 'ended' | 'user' { return this.tables.closeGuest(tokenHash); }

  async closeUser(identity: Identity): Promise<{ workspaceId: string; shardId: string }[]> {
    await wakeWithin(this.ctx.storage, DAY);
    return this.tables.closeUser(identity);
  }

  async startMove(workspaceId: string, toShardId: string): Promise<Move | { no: string } | null> {
    // To finish it if it stops halfway.
    await wakeWithin(this.ctx.storage, HOUR);
    return this.tables.startMove(workspaceId, toShardId);
  }
  useCopy(run: number): boolean { return this.tables.useCopy(run); }
  cancelMove(run: number): void { this.tables.cancelMove(run); }
  endMove(run: number): void { this.tables.endMove(run); }
  unfinishedMoves(startedBefore: number): { workspaceId: string; to: string }[] { return this.tables.unfinishedMoves(startedBefore); }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const [isMoving, hasGuests] = [this.tables.unfinishedMoves(now).length > 0, this.tables.hasGuests()];
    if (!isMoving && !hasGuests) return;
    // First, so that an error does not end the later ones.
    await this.ctx.storage.setAlarm(now + (isMoving ? HOUR : DAY));
    const gateway = createGateway({ control: () => this, shard: shardOf(this.env), listen: listenOn(this.env) });
    // A move that began less than an hour ago may still be running.
    if (isMoving) await gateway.finishMoves(now - HOUR);
    if (hasGuests && await gateway.removeGuests()) await this.ctx.storage.setAlarm(Date.now() + MINUTE);
  }
}

// The relay counts what each workspace asks, by a name that says nothing about it.
const relayOf = (binding: Fetcher) => (workspaceId: string): typeof fetch => (url, init) => {
  const headers = new Headers(init?.headers);
  headers.set('Goaal-Caller', createHash('sha256').update(workspaceId).digest('hex'));
  return binding.fetch(url as string, { ...init, headers });
};

export class ShardDatabase extends DurableObject<WorkerEnv> {
  private readonly shard: Shard & SocketShard;
  private readonly historyDelay: number;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    const settings = readSettings(env);
    this.historyDelay = settings.historyDelay;
    this.shard = createShard(openDatabase(ctx.storage), settings, filesOf(env, settings), {
      tabs: createTabs(ctx),
      historyWaits: () => ctx.waitUntil(wakeWithin(ctx.storage, this.historyDelay)),
      ...(env.RELAY ? { relayFetch: relayOf(env.RELAY) } : {}),
    });
    void ctx.blockConcurrencyWhile(async () => {
      if (await ctx.storage.getAlarm() === null) await ctx.storage.setAlarm(Date.now() + DAY);
    });
  }

  addWorkspace(workspaceId: string): void { this.shard.addWorkspace(workspaceId); }
  dropUnused(workspaceId: string): boolean { return this.shard.dropUnused(workspaceId); }
  closeSample(workspaceId: string): boolean { return this.shard.closeSample(workspaceId); }
  reopenSample(workspaceId: string): void { this.shard.reopenSample(workspaceId); }
  closeEmpty(workspaceId: string): boolean { return this.shard.closeEmpty(workspaceId); }
  countGoals(workspaceId: string, withPlaybooks?: boolean): number { return this.shard.countGoals(workspaceId, withPlaybooks); }
  goalList(workspaceId: string): { ids: string[]; shared: boolean } { return this.shard.goalList(workspaceId); }
  disconnectAgents(workspaceId: string, personId?: string): void { this.shard.disconnectAgents(workspaceId, personId); }
  deleteWorkspace(workspaceId: string): Promise<void> { return this.shard.deleteWorkspace(workspaceId); }
  answer(access: Access, request: Request, who?: Who): Promise<Response> { return this.shard.answer(access, request, who); }
  askedBy(token: string): { who?: Who; workspaceId: string } | null { return this.shard.askedBy(token); }
  upload(token: string, request: Request, access: Access): Promise<Response> { return this.shard.upload(token, request, access); }
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer> { return this.shard.callTool(access, name, args); }
  closeTabs(workspaceId: string): void { this.shard.closeTabs(workspaceId); }
  sharesChanged(goals: string[], members: string[]): void { this.shard.sharesChanged(goals, members); }

  // Only for a socket: see listenOn() below.
  override fetch(request: Request): Response {
    const { access, shardId, until } = JSON.parse(decodeURIComponent(request.headers.get(LISTENER)!)) as Listener;
    return this.shard.listen(access, shardId, until);
  }
  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void { this.shard.heard(tabOf(socket), String(message)); }
  override webSocketClose(socket: WebSocket, code: number): void {
    // 1005 and 1006 only say that the page gave no reason, and can't be sent.
    try { socket.close([1005, 1006].includes(code) ? 1000 : code); } catch { /* It is closed. */ }
    this.shard.closed(tabOf(socket).info);
  }
  override webSocketError(socket: WebSocket): void { this.shard.closed(tabOf(socket).info); }

  // See models/goal-move.ts.
  hasGoal(...args: Parameters<RemoteMoves['hasGoal']>): ReturnType<RemoteMoves['hasGoal']> { return this.shard.hasGoal(...args); }
  checkFolder(...args: Parameters<RemoteMoves['checkFolder']>): ReturnType<RemoteMoves['checkFolder']> { return this.shard.checkFolder(...args); }
  leaveGoal(...args: Parameters<RemoteMoves['leaveGoal']>): ReturnType<RemoteMoves['leaveGoal']> { return this.shard.leaveGoal(...args); }
  goalRows(...args: Parameters<RemoteMoves['goalRows']>): ReturnType<RemoteMoves['goalRows']> { return this.shard.goalRows(...args); }
  removeMoved(...args: Parameters<RemoteMoves['removeMoved']>): ReturnType<RemoteMoves['removeMoved']> { return this.shard.removeMoved(...args); }
  beginArrival(...args: Parameters<RemoteMoves['beginArrival']>): ReturnType<RemoteMoves['beginArrival']> { return this.shard.beginArrival(...args); }
  copyFiles(...args: Parameters<RemoteMoves['copyFiles']>): ReturnType<RemoteMoves['copyFiles']> { return this.shard.copyFiles(...args); }
  addRows(...args: Parameters<RemoteMoves['addRows']>): ReturnType<RemoteMoves['addRows']> { return this.shard.addRows(...args); }
  finishArrival(...args: Parameters<RemoteMoves['finishArrival']>): ReturnType<RemoteMoves['finishArrival']> { return this.shard.finishArrival(...args); }
  cancelArrival(...args: Parameters<RemoteMoves['cancelArrival']>): ReturnType<RemoteMoves['cancelArrival']> { return this.shard.cancelArrival(...args); }

  // See models/sqlite/move-tables.ts.
  holdWorkspace(workspaceId: string, run: number): boolean { return this.shard.holdWorkspace(workspaceId, run); }
  receiveWorkspace(workspaceId: string, run: number): boolean { return this.shard.receiveWorkspace(workspaceId, run); }
  writeRows(workspaceId: string, run: number, table: string, rows: RowPage['rows']): boolean { return this.shard.writeRows(workspaceId, run, table, rows); }
  fillSearch(workspaceId: string, run: number, after: string): { next: string | null } | null { return this.shard.fillSearch(workspaceId, run, after); }
  openWorkspace(workspaceId: string, run: number): boolean { return this.shard.openWorkspace(workspaceId, run); }
  dropWorkspace(workspaceId: string, run: number): void { this.shard.dropWorkspace(workspaceId, run); }
  readRows(workspaceId: string, from: PagePlace | null): RowPage { return this.shard.readRows(workspaceId, from); }
  checkRows(workspaceId: string, from: PagePlace | null): PageCheck { return this.shard.checkRows(workspaceId, from); }

  override async alarm(): Promise<void> {
    const { storage } = this.ctx;
    const now = Date.now();
    const cleanUpAt = await storage.get<number>('cleanUpAt') ?? 0;
    const isDaily = now >= cleanUpAt;
    // First, so that something that fails does not end the later ones.
    await storage.setAlarm(isDaily ? now + DAY : cleanUpAt);
    let failed: unknown;
    try { if (await this.shard.storeHistory()) await wakeWithin(storage, 1000); }
    catch (error) {
      console.error('Could not move all history to files:', (error as Error).name);
      await wakeWithin(storage, this.historyDelay);
    }
    // After the history: there may be more images to remove than one run can ask R2 for.
    if (isDaily) await this.shard.cleanUp().then(() => storage.put('cleanUpAt', now + DAY), error => { failed = error; });
    // Cloudflare then calls this again.
    if (failed) throw failed;
  }
}

const shardOf = (env: WorkerEnv) => (shardId: string) => env.SHARDS.get(env.SHARDS.idFromName(shardId));

// Who asks for a socket, as this Worker found it. Nobody else can ask a shard anything.
interface Listener { access: Access; shardId: string; until?: number }
const LISTENER = 'goaal-listener';
const listenOn = (env: WorkerEnv) => (shardId: string, access: Access, until?: number): Promise<Response> => shardOf(env)(shardId).fetch('https://shard/news', {
  headers: { Upgrade: 'websocket', [LISTENER]: encodeURIComponent(JSON.stringify({ access, shardId, until } satisfies Listener)) },
});

const controlOf = (env: WorkerEnv) => () => env.CONTROL.get(env.CONTROL.idFromName('control'));

const gatewayOf = (env: WorkerEnv, { shards }: Settings) => createGateway({
  control: controlOf(env),
  shard: shardOf(env),
  listen: listenOn(env),
  hasShard: shardId => Number(shardId.replace('shard_', '')) < shards,
});

const passes = async (limiter: RateLimit | undefined, key: string): Promise<boolean> => !limiter || (await limiter.limit({ key })).success;

function start(env: WorkerEnv) {
  // Cloudflare always writes this header itself, so nobody can fake it.
  const settings = { ...readSettings(env), addressHeader: 'CF-Connecting-IP' };
  // Each shard opens the files itself. This says at once when they are not set up.
  filesOf(env, settings);
  const keyFor = createUserKeyResolver(controlOf(env));
  return createApp(settings, { users: {
    ...gatewayOf(env, settings),
    mayAsk: async who => passes(env.USER_LIMITER, await keyFor(who)),
    mayTry: (address, forApps) => passes(forApps ? env.APP_LIMITER : env.REQUEST_LIMITER, address),
  } });
}

// Kept between requests.
let started: { env: WorkerEnv; app: ReturnType<typeof start> } | undefined;

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext<{ relay?: boolean }>): Promise<Response> {
    try {
      if (started?.env !== env) started = { env, app: start(env) };
    } catch (error) {
      console.error((error as Error).message);
      return Echo.Error(503, 'This server is not set up yet.');
    }
    // Only the binding of the relay to this Worker can set these props.
    return started.app.fetch(request, { fromRelay: ctx.props?.relay === true, ...(env.RELAY ? { RELAY: env.RELAY } : {}) } as AppEnv['Bindings']);
  },
};
