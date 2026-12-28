// One Durable Object per user, with their goals in its own SQLite database. Only the Worker
// (index.ts) can reach it, after it has checked who the user is.
import { DurableObject } from 'cloudflare:workers';
import type { GoalRepository } from '../models/goal-rules.ts';
import { bindings } from '../routes/router.ts';
import type { Routes } from '../routes/router.ts';
import { callGoalTool } from '../tools/goal-tools.ts';
import type { GoalEnv } from '../types/_interface.ts';
import { goalLimits, maxBodyBytes } from './config.ts';
import type { HostedEnv } from './config.ts';
import { openHostedDatabase } from './database.ts';
import { createHostedRepository } from './goal-repository.ts';
import { hostedRoutes } from './routes.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export class UserGoals extends DurableObject<HostedEnv> {
  private readonly repository: GoalRepository;
  private readonly routes: Routes<GoalEnv>;

  constructor(ctx: DurableObjectState, env: HostedEnv) {
    super(ctx, env);
    this.repository = createHostedRepository(openHostedDatabase(ctx.storage), goalLimits(env));
    this.routes = hostedRoutes(maxBodyBytes(env));
  }

  override async fetch(request: Request): Promise<Response> {
    // The repository does one thing at a time by itself.
    const env: GoalEnv = { repository: this.repository, inOrder: action => action() };
    return this.routes.fetch(request, bindings(env, { paired: true, trusted: true }));
  }

  // The goal, task and note tools that agents use. The MCP server will call it. An error is an answer
  // too: Cloudflare logs one that is thrown, and its text can hold a goal's title.
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
    try {
      if (name === 'set_task_state' && args.reason !== undefined) throw new Error('Task chats are not available in the cloud yet. Leave out reason.');
      return { result: JSON.stringify(await callGoalTool(this.repository, name, args)) };
    } catch (error) { return { error: (error as Error).message }; }
  }
}
