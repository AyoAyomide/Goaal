// Starts the server on Cloudflare Workers. The control database and each shard are a Durable Object with
// its own SQLite database. Only this Worker can reach them, through models/gateway.ts.
import { DurableObject } from 'cloudflare:workers';
import { createApp } from '../app.ts';
import { readSettings } from '../config.ts';
import type { SettingName, Settings } from '../config.ts';
import Echo from '../helpers/@response.ts';
import { createGateway } from '../models/gateway.ts';
import { createShard } from '../models/shard.ts';
import type { Shard, ToolAnswer } from '../models/shard.ts';
import { createControlTables } from '../models/sqlite/control-tables.ts';
import type { Access, ControlTables, Identity, Place } from '../models/sqlite/control-tables.ts';
import type { FileContents } from '../models/workspace-files.ts';
import { createBucket } from './bucket.ts';
import { openDatabase } from './database.ts';

const DAY = 24 * 60 * 60 * 1000;

// The bindings and vars of wrangler.jsonc.
export interface WorkerEnv extends Partial<Record<SettingName, string>> {
  CONTROL: DurableObjectNamespace<ControlDatabase>;
  SHARDS: DurableObjectNamespace<ShardDatabase>;
  FILES?: R2Bucket;
  REQUEST_LIMITER?: RateLimit;
  USER_LIMITER?: RateLimit;
}

function filesOf({ FILES }: WorkerEnv, { files }: Settings): FileContents {
  if (files !== 'r2' || !FILES) throw new Error('Set GOAAL_FILES=r2, and add an R2 bucket with the binding FILES.');
  return createBucket(FILES);
}

export class ControlDatabase extends DurableObject<WorkerEnv> {
  private readonly tables: ControlTables;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.tables = createControlTables(openDatabase(ctx.storage), readSettings(env).shards);
  }

  find(identity: Identity, workspaceId?: string): Place { return this.tables.find(identity, workspaceId); }
  shardForNew(): string { return this.tables.shardForNew(); }
  add(identity: Identity, workspaceId: string, shardId: string): boolean { return this.tables.add(identity, workspaceId, shardId); }
}

export class ShardDatabase extends DurableObject<WorkerEnv> {
  private readonly shard: Shard;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    const settings = readSettings(env);
    this.shard = createShard(openDatabase(ctx.storage), settings, filesOf(env, settings));
    void ctx.blockConcurrencyWhile(async () => {
      if (await ctx.storage.getAlarm() === null) await ctx.storage.setAlarm(Date.now() + DAY);
    });
  }

  addWorkspace(workspaceId: string): void { this.shard.addWorkspace(workspaceId); }
  dropUnused(workspaceId: string): void { this.shard.dropUnused(workspaceId); }
  answer(access: Access, request: Request): Promise<Response> { return this.shard.answer(access, request); }
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer> { return this.shard.callTool(access, name, args); }

  override async alarm(): Promise<void> {
    // First, so that a cleaning that fails does not end the daily ones.
    await this.ctx.storage.setAlarm(Date.now() + DAY);
    await this.shard.cleanUp();
  }
}

// The MCP server will use it too.
export const gatewayOf = (env: WorkerEnv) => createGateway({
  control: () => env.CONTROL.get(env.CONTROL.idFromName('control')),
  shard: shardId => env.SHARDS.get(env.SHARDS.idFromName(shardId)),
});

const passes = async (limiter: RateLimit | undefined, key: string): Promise<boolean> => !limiter || (await limiter.limit({ key })).success;

function start(env: WorkerEnv) {
  const settings = readSettings(env);
  // Each shard opens the files itself. This says at once when they are not set up.
  filesOf(env, settings);
  return createApp(settings, { users: {
    answer: gatewayOf(env).answer,
    mayAsk: ({ provider, subject }) => passes(env.USER_LIMITER, JSON.stringify([provider, subject])),
    mayTry: request => passes(env.REQUEST_LIMITER, request.headers.get('cf-connecting-ip') ?? 'unknown'),
  } });
}

// Kept between requests.
let started: { env: WorkerEnv; app: ReturnType<typeof start> } | undefined;

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      if (started?.env !== env) started = { env, app: start(env) };
    } catch (error) {
      console.error((error as Error).message);
      return Echo.Error(503, 'This server is not set up yet.');
    }
    return started.app.fetch(request);
  },
};
