// Types shared by the Worker, its middleware, services and Durable Objects.
import type { CreateLimiter } from '../models/room/createLimiter.ts';
import type { ShareRoom } from '../models/room/shareRoom.ts';
import type { ServiceConfigShape } from '../constants/config.ts';

export interface Env {
  ROOMS: DurableObjectNamespace<ShareRoom>;
  CREATE_LIMITS: DurableObjectNamespace<CreateLimiter>;
  GOALS: R2Bucket;
  // Missing in some local setups; then only the create limit applies.
  REQUEST_LIMITER?: RateLimit;
  // 1: only for the Goaal server in the same account.
  SERVER_ONLY?: string;
  // The Goaal server that hears about changes: in the same account, or at an address.
  SERVER?: Fetcher;
  SERVER_URL?: string;
  // Optional shared secret sent as X-Goaal-Relay-Secret on server notifications.
  SERVER_SECRET?: string;
  // Header containing the caller's IP address when behind a trusted reverse proxy.
  ADDRESS_HEADER?: string;
  LOOKING_MINUTES?: string;
  MAX_BODY_MB?: string;
  MAX_MEMBERS?: string;
  ONLINE_SECONDS?: string;
  CREATE_LIMIT_PER_HOUR?: string;
  INACTIVE_DAYS?: string;
}

export interface EncryptedPayload {
  iv: string;
  data: string;
}

// What a room answers to the Worker. `status` is the HTTP status to send.
export interface MemberInfo { memberId: string; joinedAt: number; online: boolean; name?: EncryptedPayload }
export type JsonValue = string | number | boolean | null | MemberInfo[];
export interface RoomResult {
  status: number;
  data?: { [key: string]: JsonValue };
  errors?: string;
}

// Checked values that middleware hands to the service, like res.locals in Express.
export interface Locals {
  config: ServiceConfigShape;
  shareId: string;
  memberId: string;
  knownVersion: number;
  baseVersion: number;
  payload: EncryptedPayload;
  verifier: string;
  // undefined: no change, null: remove the stored name.
  name: EncryptedPayload | null | undefined;
  // undefined: no change, null: nobody looks at the goal there anymore.
  follow: string | null | undefined;
  // The room proof from `Authorization: Goaal <proof>`, or from the socket subprotocol.
  proof: string | null;
  hostToken: string | null;
  memberToken: string | null;
}

export interface RouteContext {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
  params: Record<string, string>;
  body: Record<string, unknown>;
  locals: Partial<Locals> & Pick<Locals, 'config'>;
}

// A middleware returns a Response to stop the chain, or nothing to go on.
export type Middleware = (c: RouteContext) => Response | void | Promise<Response | void>;
export type Handler = (c: RouteContext) => Response | Promise<Response>;
