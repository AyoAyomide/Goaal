// Types shared by the routes, their middleware and services.
import type { createChatRepository } from '../models/chat-repository.ts';
import type { GoalRepository } from '../models/goal-rules.ts';
import type { WorkspaceRepository } from '../models/workspace-repository.ts';
import type { HistoryPage } from '../models/chat-history.ts';
import type { createShares } from '../local/share-sync.ts';
import type { SettingsStore } from '../local/settings.ts';

// What the goal routes work on, on this computer and on the hosted Goaal (hosted/user-goals.ts).
export interface GoalEnv {
  repository: GoalRepository;
  // Runs one save or read of the workspace at a time.
  inOrder<T>(action: () => Promise<T>): Promise<T>;
}

// What all routes on this computer work on: see local/api.ts.
export interface Env extends GoalEnv {
  repository: WorkspaceRepository;
  chats: ReturnType<typeof createChatRepository>;
  readonly shares: ReturnType<typeof createShares>;
  settings: SettingsStore;
  version: string;
  apiVersion: number;
}

// How the request came in, as checked by the server: see local/app-server.ts.
export interface Caller {
  // This computer's own page, or the hosted site with a pairing token.
  paired: boolean;
  // The hosted site with a pairing token: it may write although it is another site.
  trusted: boolean;
}

// Checked values that middleware hands to the service.
export interface Locals {
  goalId: string;
  version: string | undefined;
  historyPage: HistoryPage;
  taskId: string;
  tabId: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface RouteContext<E extends GoalEnv = Env> {
  request: Request;
  url: URL;
  env: E;
  caller: Caller;
  params: Record<string, string>;
  body: Record<string, unknown>;
  locals: Partial<Locals>;
}

// A middleware returns a Response to stop the chain, or nothing to go on.
export type Middleware<E extends GoalEnv = Env> = (c: RouteContext<E>) => Response | void | Promise<Response | void>;
export type Handler<E extends GoalEnv = Env> = (c: RouteContext<E>) => Response | Promise<Response>;
// Answers an error that a route's middleware or service threw.
export type OnError = (error: unknown, route: string) => Response;
