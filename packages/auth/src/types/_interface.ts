// Types shared by the Worker, its middleware, services, providers and Durable Object.
import type { AuthStore } from '../models/account/authStore.ts';
import type { ServiceConfigShape } from '../constants/config.ts';
import type { GrantKind, ProviderKind } from './_enums.ts';

export interface Env {
  AUTH_STORE: DurableObjectNamespace<AuthStore>;
  REQUEST_LIMITER?: RateLimit;
  START_LIMITER?: RateLimit;

  // Core auth settings
  AUTH_PROVIDER?: string;
  AUTH_ISSUER?: string;
  AUTH_AUDIENCE?: string;
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
  SERVER_URL?: string;
  AUTH_SIGNING_JWK?: string;

  // Firebase Auth settings (used only in models/providers/firebase.ts)
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_EMULATOR_HOST?: string;
  GOOGLE_CLIENT_ID?: string;

  // Generic OpenID Connect settings (used only in models/providers/oidc.ts)
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_REDIRECT_URI?: string;
  OIDC_SCOPES?: string;

  // Optional SMTP settings (read from config, never hardcoded)
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM?: string;

  // Lifetimes and limits
  ACCESS_TOKEN_SECONDS?: string;
  REFRESH_TOKEN_DAYS?: string;
  REFRESH_GRACE_SECONDS?: string;
  MAX_CLI_GRANTS?: string;
  CLI_SESSION_SECONDS?: string;
  OIDC_STATE_SECONDS?: string;
  MAX_PASSWORD_TRIES?: string;
  PASSWORD_WAIT_MINUTES?: string;
  MAX_EMAILS_PER_HOUR?: string;
  RECENT_SIGN_IN_MINUTES?: string;
  MAX_BODY_KB?: string;
}

export interface ProviderIdentity {
  // Stable key identifying the provider, e.g. "firebase" or "oidc:https://accounts.example.com"
  providerKey: string;
  kind: ProviderKind;
  subject: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  // When the service last saw a new password, if it says so.
  passwordChangedAt?: number;
  // When the person last showed this service who they are. Missing: just now. 0: it did not say.
  checkedAt?: number;
}

export interface LinkedIdentityView {
  id: string;
  providerKey: string;
  kind: ProviderKind;
  email?: string;
  linkedAt: number;
}

export interface UserProfile {
  id: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  createdAt: number;
  providers: LinkedIdentityView[];
}

export interface CliGrantView {
  id: string;
  // The same for each sign-in of a computer with this name: see deviceOf.
  device: string;
  label: string;
  createdAt: number;
  lastUsedAt: number;
}

// A command that waits for someone to approve it.
export interface CliRequestView {
  label: string;
  place?: string;
  startedAt: number;
  expiresAt: number;
}

export interface AuthTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  // The session, which is the CLI grant for a command.
  sid: string;
  kind: GrantKind;
  // Which computer a command is on. Unlike `sid`, it stays the same when that computer connects again.
  device?: string;
}

export interface PublicJwk {
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
  kid?: string;
  use?: string;
  alg?: string;
}

export interface StoreResult<T = Record<string, unknown>> {
  status: number;
  data?: T;
  errors?: string;
}

export interface Locals {
  config: ServiceConfigShape;
  userId: string;
  claims: AuthTokenClaims;
  bearerToken: string;
  // When this session began, with a password or at the sign-in service.
  signedInAt: number;

  // What the body checks found. Each service reads only what its own chain sets.
  email: string;
  password: string;
  displayName?: string;
  googleIdToken: string;
  requestUri?: string;
  nonce?: string;
  firebaseIdToken: string;
  firebaseIdTokens: string[];
  oobCode: string;
  refreshToken: string;
  provider: ProviderKind;
  redirectUri: string;
  // The service must check who it is, and not use a session that is open there.
  again: boolean;
  code: string;
  state: string;
  browserSecret: string;
  linked: string;
  userCode: string;
  label?: string;
  sessionId: string;
  pollSecret: string;
  grantId: string;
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
