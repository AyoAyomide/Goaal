// Types shared by the Worker/Node server, middleware, services, providers, and store.
import type { AuthStore } from '../models/account/authStore.ts';
import type { ServiceConfigShape } from '../constants/config.ts';
import type { GrantKind } from './_enums.ts';

export interface Env {
  AUTH_STORE: DurableObjectNamespace<AuthStore>;
  REQUEST_LIMITER?: RateLimit;
  START_LIMITER?: RateLimit;

  // Core auth settings
  AUTH_ISSUER?: string;
  AUTH_AUDIENCE?: string;
  APP_URL?: string;
  ALLOWED_ORIGINS?: string;
  SERVER_URL?: string;
  AUTH_SIGNING_JWK?: string;

  // Sign in with Google (web client from Google Cloud Console). The secret never leaves this service.
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;

  // SMTP mail server for email + password confirmation and password reset links
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_SECURITY?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM?: string;

  // Password hashing: scrypt (default) or pbkdf2, which needs the pepper
  PASSWORD_HASH?: string;
  PASSWORD_PEPPER?: string;

  // Lifetimes and limits
  ACCESS_TOKEN_SECONDS?: string;
  REFRESH_TOKEN_DAYS?: string;
  REFRESH_GRACE_SECONDS?: string;
  MAX_CLI_GRANTS?: string;
  CLI_SESSION_SECONDS?: string;
  MAX_PASSWORD_TRIES?: string;
  PASSWORD_WAIT_MINUTES?: string;
  MAX_EMAILS_PER_HOUR?: string;
  CONFIRM_LINK_HOURS?: string;
  RESET_LINK_MINUTES?: string;
  RECENT_SIGN_IN_MINUTES?: string;
  MAX_BODY_KB?: string;
}

// What the page sends after Google sent someone back to it.
export interface GoogleAnswer { code: string; codeVerifier: string; nonce: string; redirectUri: string }

export interface GoogleIdentity {
  subject: string;
  email: string;
  // True when Google hosts mail for this address (Gmail or Google Workspace).
  isOwner: boolean;
  displayName?: string;
  checkedAt: number;
  expiresAt: number;
}

export interface UserProfile {
  id: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
  createdAt: number;
}

export interface CliGrantView {
  id: string;
  // Stable identifier for a computer name so workspace limits persist across reconnects.
  device: string;
  label: string;
  createdAt: number;
  lastUsedAt: number;
}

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
  sid: string;
  kind: GrantKind;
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
  signedInAt: number;

  // Validated request body / params fields populated by middleware.
  email: string;
  password: string;
  displayName?: string;
  google: GoogleAnswer;
  emailToken: string;
  oobCode: string;
  refreshToken: string;
  // Only from a browser, which has its refresh token in a cookie.
  webSessionId?: string;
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

export type Middleware = (c: RouteContext) => Response | void | Promise<Response | void>;
export type Handler = (c: RouteContext) => Response | Promise<Response>;
