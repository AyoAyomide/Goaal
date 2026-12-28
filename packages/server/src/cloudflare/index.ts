// Starts the server on Cloudflare Workers. Each user has a Durable Object, with their goals in its own
// SQLite database. Only this Worker can reach it, after access/signed-in.ts has checked who asks.
import { DurableObject } from 'cloudflare:workers';
import { createApp } from '../app.ts';
import { readSettings } from '../config.ts';
import type { SettingName } from '../config.ts';
import Echo from '../helpers/@response.ts';
import { createUserGoals } from '../models/user-goals.ts';
import type { ToolAnswer, UserGoals as Goals } from '../models/user-goals.ts';
import { openDatabase } from './database.ts';

// The bindings and vars of wrangler.jsonc.
export interface WorkerEnv extends Partial<Record<SettingName, string>> {
  USERS: DurableObjectNamespace<UserGoals>;
  // Missing in some local setups; then nothing limits the requests.
  REQUEST_LIMITER?: RateLimit;
  USER_LIMITER?: RateLimit;
}

export class UserGoals extends DurableObject<WorkerEnv> {
  private readonly goals: Goals;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.goals = createUserGoals(openDatabase(ctx.storage), readSettings(env));
  }

  override fetch(request: Request): Promise<Response> { return this.goals.fetch(request); }

  // The MCP server will use it.
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolAnswer> { return this.goals.callTool(name, args); }
}

const passes = async (limiter: RateLimit | undefined, key: string): Promise<boolean> => !limiter || (await limiter.limit({ key })).success;

const start = (env: WorkerEnv) => createApp(readSettings(env), { users: {
  answer: (userId, request) => env.USERS.get(env.USERS.idFromName(`user:${userId}`)).fetch(request),
  mayAsk: userId => passes(env.USER_LIMITER, userId),
  mayTry: request => passes(env.REQUEST_LIMITER, request.headers.get('cf-connecting-ip') ?? 'unknown'),
} });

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
