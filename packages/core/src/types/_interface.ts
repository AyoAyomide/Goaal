// Types shared by the routes, their middleware and services.
import type { createChatRepository } from '../models/chat-repository.ts';
import type { WorkspaceRepository } from '../models/workspace-repository.ts';
import type { HistoryPage } from '../models/chat-history.ts';
import type { createShares } from '../local/share-sync.ts';
import type { SettingsStore } from '../local/settings.ts';

// What the routes work on. Whoever starts the server makes it: see local/api.ts.
export interface Env {
  repository: WorkspaceRepository;
  chats: ReturnType<typeof createChatRepository>;
  readonly shares: ReturnType<typeof createShares>;
  settings: SettingsStore;
  version: string;
  apiVersion: number;
  // Runs one save or read of the workspace at a time.
  inOrder<T>(action: () => Promise<T>): Promise<T>;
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

export interface RouteContext {
  request: Request;
  url: URL;
  env: Env;
  caller: Caller;
  params: Record<string, string>;
  body: Record<string, unknown>;
  locals: Partial<Locals>;
}

// A middleware returns a Response to stop the chain, or nothing to go on.
export type Middleware = (c: RouteContext) => Response | void | Promise<Response | void>;
export type Handler = (c: RouteContext) => Response | Promise<Response>;
// Answers an error that a route's middleware or service threw.
export type OnError = (error: unknown, route: string) => Response;
