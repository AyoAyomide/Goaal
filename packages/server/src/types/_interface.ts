// Types shared by the routes, their middleware and services.
import type { Next } from 'hono';
import type { Agents } from '../models/agents.ts';
import type { MessageLimits } from '../config.ts';
import type { NewPost } from '../models/chat-post.ts';
import type { ChatRepository } from '../models/chat-repository.ts';
import type { GoalRepository } from '../models/goal-rules.ts';
import type { HistoryPage } from '../models/chat-history.ts';
import type { OwnRepository } from '../node/own-goals.ts';
import type { Shares } from '../models/shares.ts';
import type { SettingsStore } from '../node/settings.ts';

// What the goal routes work on, with and without sign-in (models/shard.ts).
export interface GoalEnv {
  repository: GoalRepository;
  maxFileBytes?: number;
  // Runs one save or read of the workspace at a time.
  inOrder<T>(action: () => Promise<T>): Promise<T>;
}

// The same, for the chat routes.
export interface ChatEnv extends GoalEnv { chats: ChatRepository; agents: Agents; messages: MessageLimits }

// The same, for the routes of shared goals.
export interface ShareEnv extends ChatEnv { readonly shares: Shares }

// What all routes on this computer work on: see node/api.ts.
export interface Env extends ShareEnv {
  repository: OwnRepository;
  settings: SettingsStore;
  version: string;
  apiVersion: number;
}

// How the request came in, as checked by the server: see node/app-server.ts.
export interface Caller {
  // The server knows who asks, by their token: they may write although the page is another site.
  trusted: boolean;
}

// Values that middleware hands to the service: the JSON body, and checked parts of the request.
export interface Locals {
  body: Record<string, unknown>;
  goalId: string;
  version: string | undefined;
  historyPage: HistoryPage;
  post: NewPost;
  taskId: string;
  bytes: Uint8Array<ArrayBuffer>;
  onError: OnError;
}

// `c.env` holds what the routes work on, and who asks. `c.var` holds the values above.
export interface HonoEnv<E extends GoalEnv = Env> {
  Bindings: E & { caller: Caller };
  Variables: Partial<Locals>;
}
// The part of Hono's context that the routes use. Hono's own type fits one set of routes only, and
// some also run with sign-in, which has less in `env`.
export interface RouteContext<E extends GoalEnv = Env> {
  readonly env: E & { caller: Caller };
  readonly var: Readonly<Partial<Locals>>;
  readonly req: {
    raw: Request;
    method: string;
    path: string;
    header(name: string): string | undefined;
    query(name: string): string | undefined;
    param(name: string): string | undefined;
  };
  set<K extends keyof Locals>(name: K, value: Locals[K] | undefined): void;
}
// A middleware returns a Response to stop the chain, or calls next() to go on.
export type Middleware<E extends GoalEnv = Env> = (c: RouteContext<E>, next: Next) => Promise<Response | void>;
export type Handler<E extends GoalEnv = Env> = (c: RouteContext<E>) => Response | Promise<Response>;
// Answers an error that a route's middleware or service threw.
export type OnError = (error: unknown, route: string) => Response;
