// Singleton Durable Object holding Goaal user IDs, linked provider identities, ES256 signing
// keys, refresh tokens, OIDC PKCE state, and CLI browser login sessions and grants.
//
// Secrets (refresh tokens, CLI poll secrets) are stored only as SHA-256 hashes.
import { DurableObject } from 'cloudflare:workers';
import {
  GRANT_ID_PREFIX,
  MAX_CLI_GRANTS,
  REFRESH_PREFIX,
  SESSION_ID_PREFIX,
  USER_ID_PREFIX,
} from '../../constants/index.ts';
import { serviceConfig } from '../../constants/config.ts';
import {
  hashToken,
  randomId,
  randomToken,
  randomUserCode,
  tokenMatches,
} from '../../helpers/@crypto.ts';
import {
  generateSigningKeyPair,
  keyPairFromPrivateJwk,
  signJwt,
  verifyJwt,
  type StoredSigningKey,
} from '../../helpers/@jwt.ts';
import { GRANT_KIND, type GrantKind, type ProviderKind } from '../../types/_enums.ts';
import type {
  AuthTokenClaims,
  CliGrantView,
  Env,
  LinkedIdentityView,
  ProviderIdentity,
  PublicJwk,
  StoreResult,
  UserProfile,
} from '../../types/_interface.ts';

interface UserRecord {
  id: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  createdAt: number;
  updatedAt: number;
}

interface IdentityRecord {
  userId: string;
  providerKey: string;
  kind: ProviderKind;
  subject: string;
  email?: string;
  linkedAt: number;
}

interface UserIdentityLink {
  providerKey: string;
  subject: string;
  kind: ProviderKind;
  email?: string;
  linkedAt: number;
}

interface RefreshRecord {
  tokenHash: string;
  userId: string;
  kind: GrantKind;
  grantId?: string;
  createdAt: number;
  expiresAt: number;
}

interface CliGrantRecord {
  id: string;
  userId: string;
  label: string;
  refreshTokenHash: string;
  createdAt: number;
  lastUsedAt: number;
}

interface CliSessionRecord {
  sessionId: string;
  userCode: string;
  pollSecretHash: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  approvedUserId?: string;
  approvedAt?: number;
  consumed?: boolean;
}

interface OidcStateRecord {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
  linkUserId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface TokenBundle {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  user: UserProfile;
  grantId?: string;
}

const identityStorageKey = (providerKey: string, subject: string): string =>
  `identity:${encodeURIComponent(providerKey)}:${encodeURIComponent(subject)}`;

const userIdentityStorageKey = (userId: string, providerKey: string): string =>
  `userIdentity:${userId}:${encodeURIComponent(providerKey)}`;

export class AuthStore extends DurableObject<Env> {
  private cachedKey?: StoredSigningKey;

  private get kv() {
    return this.ctx.storage.kv;
  }

  private config() {
    return serviceConfig(this.env);
  }

  private async signingKey(): Promise<StoredSigningKey> {
    const configured = this.config().signingJwk;
    if (configured) {
      if (!this.cachedKey) this.cachedKey = await keyPairFromPrivateJwk(configured);
      return this.cachedKey;
    }
    if (this.cachedKey) return this.cachedKey;
    let stored = this.kv.get<StoredSigningKey>('signingKey');
    if (!stored) {
      stored = await generateSigningKeyPair();
      this.kv.put('signingKey', stored);
    }
    this.cachedKey = stored;
    return stored;
  }

  private linkedProvidersOf(userId: string): LinkedIdentityView[] {
    const links: LinkedIdentityView[] = [];
    for (const [, value] of this.kv.list<UserIdentityLink>({ prefix: `userIdentity:${userId}:` })) {
      links.push({
        providerKey: value.providerKey,
        kind: value.kind,
        email: value.email,
        linkedAt: value.linkedAt,
      });
    }
    return links.sort((a, b) => a.linkedAt - b.linkedAt);
  }

  private profileOf(user: UserRecord): UserProfile {
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.displayName,
      createdAt: user.createdAt,
      providers: this.linkedProvidersOf(user.id),
    };
  }

  private async issueTokens(user: UserRecord, kind: GrantKind, grantId?: string): Promise<TokenBundle> {
    const cfg = this.config();
    const key = await this.signingKey();
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: AuthTokenClaims = {
      iss: cfg.issuer,
      aud: cfg.audience,
      sub: user.id,
      iat: nowSec,
      exp: nowSec + cfg.accessTokenSeconds,
      jti: randomToken(16),
      kind,
      ...(grantId ? { grantId } : {}),
    };
    const accessToken = await signJwt(claims as unknown as Record<string, unknown>, key.privateJwk, key.kid);

    const refreshToken = `${REFRESH_PREFIX}${randomToken(32)}`;
    const tokenHash = await hashToken(refreshToken);
    const now = Date.now();
    const record: RefreshRecord = {
      tokenHash,
      userId: user.id,
      kind,
      grantId,
      createdAt: now,
      expiresAt: now + cfg.refreshTokenMs,
    };
    this.kv.put(`refresh:${tokenHash}`, record);

    return {
      accessToken,
      refreshToken,
      expiresIn: cfg.accessTokenSeconds,
      tokenType: 'Bearer',
      user: this.profileOf(user),
      ...(grantId ? { grantId } : {}),
    };
  }

  async publicJwks(): Promise<PublicJwk[]> {
    const key = await this.signingKey();
    return [key.publicJwk];
  }

  async signInWithIdentity(identity: ProviderIdentity): Promise<StoreResult<TokenBundle>> {
    const idKey = identityStorageKey(identity.providerKey, identity.subject);
    const existing = this.kv.get<IdentityRecord>(idKey);
    const now = Date.now();

    let user: UserRecord | undefined;
    if (existing) {
      user = this.kv.get<UserRecord>(`user:${existing.userId}`);
    }

    if (!user) {
      const userId = randomId(USER_ID_PREFIX, 16);
      user = {
        id: userId,
        email: identity.email,
        emailVerified: Boolean(identity.emailVerified),
        displayName: identity.displayName,
        createdAt: now,
        updatedAt: now,
      };
      this.kv.put(`user:${userId}`, user);
      const idRecord: IdentityRecord = {
        userId,
        providerKey: identity.providerKey,
        kind: identity.kind,
        subject: identity.subject,
        email: identity.email,
        linkedAt: now,
      };
      const linkRecord: UserIdentityLink = {
        providerKey: identity.providerKey,
        subject: identity.subject,
        kind: identity.kind,
        email: identity.email,
        linkedAt: now,
      };
      this.kv.put(idKey, idRecord);
      this.kv.put(userIdentityStorageKey(userId, identity.providerKey), linkRecord);
    } else {
      let changed = false;
      if (identity.email && identity.email !== user.email) {
        user.email = identity.email;
        changed = true;
      }
      if (identity.emailVerified && !user.emailVerified) {
        user.emailVerified = true;
        changed = true;
      }
      if (identity.displayName && !user.displayName) {
        user.displayName = identity.displayName;
        changed = true;
      }
      if (changed) {
        user.updatedAt = now;
        this.kv.put(`user:${user.id}`, user);
      }
    }

    const bundle = await this.issueTokens(user, GRANT_KIND.web);
    return { status: 200, data: bundle };
  }

  async verifyAccessToken(token: string): Promise<StoreResult<{ user: UserProfile; claims: AuthTokenClaims }>> {
    const cfg = this.config();
    const jwks = await this.publicJwks();
    let claims: AuthTokenClaims;
    try {
      const { payload } = await verifyJwt(token, jwks, { issuer: cfg.issuer, audience: cfg.audience });
      claims = payload as unknown as AuthTokenClaims;
    } catch {
      return { status: 401, errors: 'invalid or expired token' };
    }

    const user = this.kv.get<UserRecord>(`user:${claims.sub}`);
    if (!user) return { status: 401, errors: 'account not found' };

    if (claims.kind === GRANT_KIND.cli && claims.grantId) {
      const grant = this.kv.get<CliGrantRecord>(`grant:${user.id}:${claims.grantId}`);
      if (!grant) return { status: 401, errors: 'cli access was revoked' };
    }

    return { status: 200, data: { user: this.profileOf(user), claims } };
  }

  async refreshSession(refreshToken: string): Promise<StoreResult<TokenBundle>> {
    if (!refreshToken || !refreshToken.startsWith(REFRESH_PREFIX)) {
      return { status: 401, errors: 'invalid refresh token' };
    }
    const oldHash = await hashToken(refreshToken);
    const record = this.kv.get<RefreshRecord>(`refresh:${oldHash}`);
    if (!record) return { status: 401, errors: 'invalid refresh token' };

    // Always consume the old refresh token (rotation).
    this.kv.delete(`refresh:${oldHash}`);

    if (record.expiresAt <= Date.now()) {
      return { status: 401, errors: 'refresh token expired' };
    }

    const user = this.kv.get<UserRecord>(`user:${record.userId}`);
    if (!user) return { status: 401, errors: 'account not found' };

    let grant: CliGrantRecord | undefined;
    if (record.kind === GRANT_KIND.cli && record.grantId) {
      grant = this.kv.get<CliGrantRecord>(`grant:${user.id}:${record.grantId}`);
      if (!grant) return { status: 401, errors: 'cli access was revoked' };
    }

    const bundle = await this.issueTokens(user, record.kind, record.grantId);
    if (grant) {
      grant.refreshTokenHash = await hashToken(bundle.refreshToken);
      grant.lastUsedAt = Date.now();
      this.kv.put(`grant:${user.id}:${grant.id}`, grant);
    }

    return { status: 200, data: bundle };
  }

  async revokeRefreshToken(refreshToken: string): Promise<StoreResult<{ revoked: boolean }>> {
    if (!refreshToken) return { status: 400, errors: 'refreshToken is required' };
    const tokenHash = await hashToken(refreshToken);
    const record = this.kv.get<RefreshRecord>(`refresh:${tokenHash}`);
    if (record) {
      this.kv.delete(`refresh:${tokenHash}`);
      if (record.kind === GRANT_KIND.cli && record.grantId) {
        this.kv.delete(`grant:${record.userId}:${record.grantId}`);
      }
    }
    return { status: 200, data: { revoked: true } };
  }

  async linkIdentity(userId: string, identity: ProviderIdentity): Promise<StoreResult<{ user: UserProfile }>> {
    const user = this.kv.get<UserRecord>(`user:${userId}`);
    if (!user) return { status: 404, errors: 'account not found' };

    const idKey = identityStorageKey(identity.providerKey, identity.subject);
    const existing = this.kv.get<IdentityRecord>(idKey);
    if (existing && existing.userId !== userId) {
      return { status: 409, errors: 'this sign-in identity is already linked to another account' };
    }

    const now = Date.now();
    this.kv.put(idKey, {
      userId,
      providerKey: identity.providerKey,
      kind: identity.kind,
      subject: identity.subject,
      email: identity.email,
      linkedAt: existing?.linkedAt ?? now,
    } satisfies IdentityRecord);

    this.kv.put(userIdentityStorageKey(userId, identity.providerKey), {
      providerKey: identity.providerKey,
      subject: identity.subject,
      kind: identity.kind,
      email: identity.email,
      linkedAt: existing?.linkedAt ?? now,
    } satisfies UserIdentityLink);

    if (identity.email && !user.email) {
      user.email = identity.email;
      user.emailVerified = Boolean(identity.emailVerified);
      user.updatedAt = now;
      this.kv.put(`user:${userId}`, user);
    }

    return { status: 200, data: { user: this.profileOf(user) } };
  }

  async unlinkIdentity(userId: string, providerKey: string): Promise<StoreResult<{ user: UserProfile }>> {
    const user = this.kv.get<UserRecord>(`user:${userId}`);
    if (!user) return { status: 404, errors: 'account not found' };

    const links = [...this.kv.list<UserIdentityLink>({ prefix: `userIdentity:${userId}:` })];
    const target = links.find(([, v]) => v.providerKey === providerKey);
    if (!target) return { status: 404, errors: 'linked provider not found' };
    if (links.length <= 1) {
      return { status: 400, errors: 'cannot unlink the only sign-in method on this account' };
    }

    this.kv.delete(target[0]);
    this.kv.delete(identityStorageKey(target[1].providerKey, target[1].subject));

    return { status: 200, data: { user: this.profileOf(user) } };
  }

  async deleteAccount(userId: string): Promise<StoreResult<{ deleted: boolean }>> {
    const user = this.kv.get<UserRecord>(`user:${userId}`);
    if (!user) return { status: 404, errors: 'account not found' };

    for (const [key, link] of this.kv.list<UserIdentityLink>({ prefix: `userIdentity:${userId}:` })) {
      this.kv.delete(identityStorageKey(link.providerKey, link.subject));
      this.kv.delete(key);
    }
    for (const [key, grant] of this.kv.list<CliGrantRecord>({ prefix: `grant:${userId}:` })) {
      this.kv.delete(`refresh:${grant.refreshTokenHash}`);
      this.kv.delete(key);
    }
    for (const [key, refresh] of this.kv.list<RefreshRecord>({ prefix: 'refresh:' })) {
      if (refresh.userId === userId) this.kv.delete(key);
    }
    this.kv.delete(`user:${userId}`);

    return { status: 200, data: { deleted: true } };
  }

  // --- OIDC PKCE state ---

  async createOidcState(redirectUri: string, linkUserId?: string): Promise<{ state: string; codeVerifier: string; nonce: string }> {
    const cfg = this.config();
    const state = randomToken(24);
    const codeVerifier = randomToken(32);
    const nonce = randomToken(16);
    const now = Date.now();
    this.kv.put(`oidcState:${state}`, {
      state,
      codeVerifier,
      nonce,
      redirectUri,
      linkUserId,
      createdAt: now,
      expiresAt: now + cfg.oidcStateMs,
    } satisfies OidcStateRecord);
    return { state, codeVerifier, nonce };
  }

  async consumeOidcState(state: string): Promise<StoreResult<OidcStateRecord>> {
    const record = this.kv.get<OidcStateRecord>(`oidcState:${state}`);
    if (!record) return { status: 400, errors: 'invalid or expired sign-in state' };
    this.kv.delete(`oidcState:${state}`);
    if (record.expiresAt <= Date.now()) {
      return { status: 400, errors: 'sign-in state expired' };
    }
    return { status: 200, data: record };
  }

  // --- CLI browser sign-in & grants ---

  async startCliSession(label: string): Promise<StoreResult<{
    sessionId: string;
    userCode: string;
    pollSecret: string;
    authorizeUrl: string;
    expiresAt: number;
  }>> {
    const cfg = this.config();
    const sessionId = randomId(SESSION_ID_PREFIX, 16);
    const userCode = randomUserCode();
    const pollSecret = randomToken(32);
    const pollSecretHash = await hashToken(pollSecret);
    const now = Date.now();
    const expiresAt = now + cfg.cliSessionMs;

    this.kv.put(`cliSession:${sessionId}`, {
      sessionId,
      userCode,
      pollSecretHash,
      label,
      createdAt: now,
      expiresAt,
    } satisfies CliSessionRecord);
    this.kv.put(`cliCode:${userCode}`, { sessionId, expiresAt });

    return {
      status: 200,
      data: {
        sessionId,
        userCode,
        pollSecret,
        authorizeUrl: `${cfg.appUrl}/auth/cli?code=${encodeURIComponent(userCode)}`,
        expiresAt,
      },
    };
  }

  async approveCliSession(userId: string, userCode: string, label?: string): Promise<StoreResult<{ approved: boolean; label: string }>> {
    const user = this.kv.get<UserRecord>(`user:${userId}`);
    if (!user) return { status: 404, errors: 'account not found' };

    const codeEntry = this.kv.get<{ sessionId: string; expiresAt: number }>(`cliCode:${userCode}`);
    if (!codeEntry) return { status: 404, errors: 'cli code not found' };

    const session = this.kv.get<CliSessionRecord>(`cliSession:${codeEntry.sessionId}`);
    if (!session || session.expiresAt <= Date.now()) {
      this.kv.delete(`cliCode:${userCode}`);
      if (session) this.kv.delete(`cliSession:${session.sessionId}`);
      return { status: 410, errors: 'cli code expired' };
    }
    if (session.approvedUserId) {
      return { status: 409, errors: 'cli code already approved' };
    }

    const existingGrants = [...this.kv.list<CliGrantRecord>({ prefix: `grant:${userId}:` })];
    if (existingGrants.length >= MAX_CLI_GRANTS) {
      return { status: 409, errors: 'too many active cli sessions; revoke an old one first' };
    }

    session.approvedUserId = userId;
    session.approvedAt = Date.now();
    if (label) session.label = label;
    this.kv.put(`cliSession:${session.sessionId}`, session);
    this.kv.delete(`cliCode:${userCode}`);

    return { status: 200, data: { approved: true, label: session.label } };
  }

  async pollCliSession(sessionId: string, pollSecret: string): Promise<StoreResult<
    | { status: 'pending' }
    | ({ status: 'approved'; grantId: string; label: string } & TokenBundle)
  >> {
    const session = this.kv.get<CliSessionRecord>(`cliSession:${sessionId}`);
    if (!session) return { status: 404, errors: 'cli session not found' };
    if (!(await tokenMatches(pollSecret, session.pollSecretHash))) {
      return { status: 403, errors: 'invalid poll secret' };
    }
    if (session.expiresAt <= Date.now()) {
      this.kv.delete(`cliSession:${sessionId}`);
      this.kv.delete(`cliCode:${session.userCode}`);
      return { status: 410, errors: 'cli session expired' };
    }
    if (!session.approvedUserId) {
      return { status: 200, data: { status: 'pending' } };
    }

    // Consume the session so it cannot be polled twice.
    this.kv.delete(`cliSession:${sessionId}`);

    const user = this.kv.get<UserRecord>(`user:${session.approvedUserId}`);
    if (!user) return { status: 404, errors: 'account not found' };

    const grantId = randomId(GRANT_ID_PREFIX, 12);
    const bundle = await this.issueTokens(user, GRANT_KIND.cli, grantId);
    const now = Date.now();
    const grant: CliGrantRecord = {
      id: grantId,
      userId: user.id,
      label: session.label,
      refreshTokenHash: await hashToken(bundle.refreshToken),
      createdAt: now,
      lastUsedAt: now,
    };
    this.kv.put(`grant:${user.id}:${grantId}`, grant);

    return {
      status: 200,
      data: {
        status: 'approved',
        grantId,
        label: grant.label,
        ...bundle,
      },
    };
  }

  async listCliGrants(userId: string): Promise<StoreResult<{ grants: CliGrantView[] }>> {
    const grants: CliGrantView[] = [];
    for (const [, grant] of this.kv.list<CliGrantRecord>({ prefix: `grant:${userId}:` })) {
      grants.push({
        id: grant.id,
        label: grant.label,
        createdAt: grant.createdAt,
        lastUsedAt: grant.lastUsedAt,
      });
    }
    grants.sort((a, b) => b.createdAt - a.createdAt);
    return { status: 200, data: { grants } };
  }

  async revokeCliGrant(userId: string, grantId: string): Promise<StoreResult<{ revoked: boolean }>> {
    const key = `grant:${userId}:${grantId}`;
    const grant = this.kv.get<CliGrantRecord>(key);
    if (!grant) return { status: 404, errors: 'cli grant not found' };
    this.kv.delete(key);
    this.kv.delete(`refresh:${grant.refreshTokenHash}`);
    return { status: 200, data: { revoked: true } };
  }
}
