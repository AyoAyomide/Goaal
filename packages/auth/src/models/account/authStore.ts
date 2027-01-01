// Singleton Durable Object holding Goaal user IDs, linked sign-ins, ES256 signing keys, sessions, OIDC PKCE state,
// and CLI browser login sessions.
//
// Each sign-in, in a browser or of a command, is one session. No refresh token is stored: each is an HMAC over the
// session ID and a counter, so an older one can still be recognised. CLI poll secrets are stored only as hashes.
//
// Other requests can run at each `await`. So after the last one, a method reads again what it is about to change.
import { DurableObject } from 'cloudflare:workers';
import {
  GRANT_ID_PREFIX,
  IDENTITY_ID_PREFIX,
  REFRESH_PATTERN,
  REFRESH_PREFIX,
  SESSION_ID_PREFIX,
  USER_ID_PREFIX,
  WEB_SESSION_PREFIX,
  SIGN_IN_AGAIN,
} from '../../constants/index.ts';
import { serviceConfig } from '../../constants/config.ts';
import {
  deviceOf,
  hashToken,
  hmacMatches,
  hmacOf,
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
import { logger } from '../../helpers/@logger.ts';
import { isConfirmed } from '../../helpers/@rules.ts';
import { firebaseDeleteAccount } from '../providers/firebase.ts';
import { GRANT_KIND, PROVIDER, type EmailKind, type GrantKind, type ProviderKind } from '../../types/_enums.ts';
import type {
  AuthTokenClaims,
  CliGrantView,
  CliRequestView,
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
  // The sign-in that the email is from. Only that one may change it.
  emailFrom?: string;
  displayName?: string;
  createdAt: number;
  updatedAt: number;
  // Every session from before this was ended.
  sessionsFrom?: number;
  // The account is gone for the person. Only their goals must still be deleted on the Goaal server.
  deleting?: boolean;
}

interface IdentityRecord {
  id: string;
  userId: string;
  providerKey: string;
  kind: ProviderKind;
  subject: string;
  email?: string;
  emailVerified: boolean;
  linkedAt: number;
}

interface SessionRecord {
  id: string;
  userId: string;
  kind: GrantKind;
  // The sign-in it began with. A command has the one of the browser that approved it.
  via: string;
  label?: string;
  signedInAt: number;
  // When the person last showed who they are, if that was before they signed in here.
  checkedAt?: number;
  lastUsedAt: number;
  // The number of the refresh token that works now, and since when.
  count: number;
  rotatedAt: number;
  expiresAt: number;
}

interface CliSessionRecord {
  sessionId: string;
  userCode: string;
  pollSecretHash: string;
  label: string;
  place?: string;
  createdAt: number;
  expiresAt: number;
  approvedUserId?: string;
  approvedVia?: string;
  approvedAt?: number;
  // The session of the command, once it asked for its tokens.
  grantId?: string;
}

interface OidcStateRecord {
  state: string;
  browserSecretHash: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
  linkUserId?: string;
  // The service has to check who it is.
  again?: boolean;
  createdAt: number;
  expiresAt: number;
}

// Someone is deleting their account. `tokens`: what Firebase needs to delete its accounts, for those that it did not confirm yet. They
// work for an hour at most.
interface DeletionRecord { userId: string; tokens: string[]; startedAt: number }

// How often something happened for one email address.
interface LimitRecord { count: number; expiresAt: number }

// `until`: a key that was replaced stays public until its last access token has ended.
interface PublishedKey { jwk: PublicJwk; until?: number }

export interface TokenBundle {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  user: UserProfile;
  grantId?: string;
}

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const FIREBASE_DELETION = 'firebaseDeletion:';
// Longer than a request takes, so that the two never work on the same deletion.
const DELETION_WAIT = 2 * MINUTE;
const CLEANED_AT_ONCE = 1000;
const SERVER_TIMEOUT = 10 * 1000;
// Firebase has its own clock.
const CLOCK_DIFFERENCE = 5 * 1000;

const identityStorageKey = (providerKey: string, subject: string): string =>
  `identity:${encodeURIComponent(providerKey)}:${encodeURIComponent(subject)}`;
const emailStorageKey = (providerKey: string, email: string): string =>
  `identityEmail:${encodeURIComponent(providerKey)}:${encodeURIComponent(email.toLowerCase())}`;
const sessionStorageKey = (sessionId: string): string => `session:${sessionId}`;

const ENDED = { status: 401, errors: 'invalid refresh token' } as const;
const NO_ACCOUNT = { status: 404, errors: 'account not found' } as const;

export class AuthStore extends DurableObject<Env> {
  private cachedKey?: StoredSigningKey;

  private get kv() {
    return this.ctx.storage.kv;
  }

  private config() {
    return serviceConfig(this.env);
  }

  // --- Keys ---

  private async signingKey(): Promise<StoredSigningKey> {
    if (this.cachedKey) return this.cachedKey;
    const configured = this.config().signingJwk;
    let key: StoredSigningKey | undefined;
    if (configured) {
      key = await keyPairFromPrivateJwk(configured);
    } else {
      key = this.kv.get<StoredSigningKey>('signingKey');
      if (!key) {
        key = await generateSigningKeyPair();
        this.kv.put('signingKey', key);
      }
    }
    this.publish(key.publicJwk);
    this.cachedKey = key;
    return key;
  }

  private publish(current: PublicJwk): void {
    const now = Date.now();
    const until = now + this.config().accessTokenSeconds * 1000 + MINUTE;
    const others = (this.kv.get<PublishedKey[]>('publishedKeys') ?? [])
      .filter(key => key.jwk.kid !== current.kid)
      .map(key => ({ jwk: key.jwk, until: key.until ?? until }))
      .filter(key => key.until > now);
    this.kv.put('publishedKeys', [{ jwk: current }, ...others] satisfies PublishedKey[]);
  }

  async publicJwks(): Promise<PublicJwk[]> {
    await this.signingKey();
    const now = Date.now();
    return (this.kv.get<PublishedKey[]>('publishedKeys') ?? []).filter(key => !key.until || key.until > now).map(key => key.jwk);
  }

  private refreshSecret(): string {
    let secret = this.kv.get<string>('refreshSecret');
    if (!secret) {
      secret = randomToken(32);
      this.kv.put('refreshSecret', secret);
    }
    return secret;
  }

  // --- Records that end by themselves ---

  // `due:` lists them by time, so that nothing has to read through all of them. When a record got more time since, the
  // clean-up only lists it again.
  private endsAt(key: string, time: number): void {
    this.kv.put(`due:${String(time).padStart(15, '0')}:${key}`, key);
  }

  private async wakeWithin(time: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + time) await this.ctx.storage.setAlarm(Date.now() + time);
  }

  // True: there are more.
  private cleanUp(): boolean {
    const now = Date.now();
    const due = [...this.kv.list<string>({ start: 'due:', end: `due:${String(now + 1).padStart(15, '0')}`, limit: CLEANED_AT_ONCE })];
    for (const [dueKey, key] of due) {
      this.kv.delete(dueKey);
      const record = this.kv.get<{ expiresAt: number }>(key);
      if (!record) continue;
      if (record.expiresAt > now) this.endsAt(key, record.expiresAt);
      else if (key.startsWith('session:')) this.endSession(record as SessionRecord);
      else this.kv.delete(key);
    }
    return due.length === CLEANED_AT_ONCE;
  }

  override async alarm(): Promise<void> {
    const hasMore = this.cleanUp();
    const deletions = [...this.kv.list<string>({ prefix: 'deletion:', limit: 100 })];
    // First, so that something that fails does not end the later ones.
    if (hasMore) await this.wakeWithin(1000);
    else if (deletions.length || [...this.kv.list({ prefix: 'due:', limit: 1 })].length) await this.wakeWithin(HOUR);
    for (const [, userId] of deletions) await this.deleteGoals(userId);
    for (const [, record] of [...this.kv.list<DeletionRecord>({ prefix: FIREBASE_DELETION, limit: 100 })]) await this.finishDeletion(record);
  }

  // --- People and their sign-ins ---

  private userOf(userId: string): UserRecord | undefined {
    const user = this.kv.get<UserRecord>(`user:${userId}`);
    return user?.deleting ? undefined : user;
  }

  private identitiesOf(userId: string): { key: string; identity: IdentityRecord }[] {
    return [...this.kv.list<string>({ prefix: `userIdentity:${userId}:` })]
      .flatMap(([, key]) => {
        const identity = this.kv.get<IdentityRecord>(key);
        return identity ? [{ key, identity }] : [];
      })
      .sort((a, b) => a.identity.linkedAt - b.identity.linkedAt);
  }

  private profileOf(user: UserRecord): UserProfile {
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.displayName,
      createdAt: user.createdAt,
      providers: this.identitiesOf(user.id).map(({ identity }): LinkedIdentityView => ({
        id: identity.id,
        providerKey: identity.providerKey,
        kind: identity.kind,
        email: identity.email,
        linkedAt: identity.linkedAt,
      })),
    };
  }

  private saveUser(user: UserRecord): void {
    user.updatedAt = Date.now();
    this.kv.put(`user:${user.id}`, user);
  }

  private saveIdentity(userId: string, said: ProviderIdentity, earlier?: IdentityRecord): IdentityRecord {
    const key = identityStorageKey(said.providerKey, said.subject);
    const identity: IdentityRecord = {
      id: earlier?.id ?? randomId(IDENTITY_ID_PREFIX, 12),
      userId,
      providerKey: said.providerKey,
      kind: said.kind,
      subject: said.subject,
      email: said.email ?? earlier?.email,
      emailVerified: said.email ? Boolean(said.emailVerified) : earlier?.emailVerified ?? false,
      linkedAt: earlier?.linkedAt ?? Date.now(),
    };
    if (earlier?.email && earlier.email !== identity.email) this.forgetEmail(earlier, key);
    this.kv.put(key, identity);
    this.kv.put(`userIdentity:${userId}:${identity.id}`, key);
    if (identity.email) this.kv.put(emailStorageKey(identity.providerKey, identity.email), key);
    return identity;
  }

  private forgetEmail({ providerKey, email }: IdentityRecord, key: string): void {
    if (!email) return;
    const emailKey = emailStorageKey(providerKey, email);
    // Someone else may have this address at the same service by now.
    if (this.kv.get<string>(emailKey) === key) this.kv.delete(emailKey);
  }

  private removeIdentity(key: string, identity: IdentityRecord): void {
    this.kv.delete(key);
    this.kv.delete(`userIdentity:${identity.userId}:${identity.id}`);
    this.forgetEmail(identity, key);
  }

  private takeEmailFrom(user: UserRecord, key: string, { email, emailVerified }: IdentityRecord): void {
    user.email = email;
    user.emailVerified = Boolean(email) && emailVerified;
    user.emailFrom = email ? key : undefined;
  }

  // `mayCreate`: false when the service is not the one that this Goaal uses for new accounts.
  async signInWithIdentity(said: ProviderIdentity, mayCreate: boolean): Promise<StoreResult<TokenBundle>> {
    if (!said.subject) return { status: 401, errors: 'sign-in was not finished' };
    if (!isConfirmed(said)) return { status: 403, errors: 'confirm your email first' };
    const key = identityStorageKey(said.providerKey, said.subject);
    const earlier = this.kv.get<IdentityRecord>(key);
    let user: UserRecord;

    if (earlier) {
      const found = this.userOf(earlier.userId);
      if (!found) return { status: 403, errors: 'this account is being deleted' };
      user = found;
      const identity = this.saveIdentity(user.id, said, earlier);
      if (!user.email || user.emailFrom === key) this.takeEmailFrom(user, key, identity);
      if (said.displayName && !user.displayName) user.displayName = said.displayName;
      // A password can also be changed on a page of the service itself, which tells nobody.
      if (said.passwordChangedAt) this.endSessions(user, { before: said.passwordChangedAt - CLOCK_DIFFERENCE });
      this.saveUser(user);
    } else {
      if (!mayCreate) return { status: 403, errors: 'new accounts can not start with this sign-in service' };
      const now = Date.now();
      user = { id: randomId(USER_ID_PREFIX, 16), emailVerified: false, displayName: said.displayName, createdAt: now, updatedAt: now };
      this.takeEmailFrom(user, key, this.saveIdentity(user.id, said));
      this.saveUser(user);
    }

    const session = this.addSession(user.id, GRANT_KIND.web, key);
    if (said.checkedAt !== undefined && said.checkedAt < session.signedInAt) {
      session.checkedAt = said.checkedAt;
      this.kv.put(sessionStorageKey(session.id), session);
    }
    return this.tokensOf(user, session);
  }

  async linkIdentity(userId: string, said: ProviderIdentity): Promise<StoreResult<{ user: UserProfile }>> {
    const user = this.userOf(userId);
    if (!user) return NO_ACCOUNT;
    if (!said.subject) return { status: 401, errors: 'sign-in was not finished' };
    // Or someone could link a sign-in with another person's address, and that person would land in this account later.
    if (!isConfirmed(said)) return { status: 403, errors: 'confirm the email of that sign-in first' };

    const key = identityStorageKey(said.providerKey, said.subject);
    const earlier = this.kv.get<IdentityRecord>(key);
    if (earlier && earlier.userId !== userId) {
      return { status: 409, errors: 'this sign-in identity is already linked to another account' };
    }
    const identity = this.saveIdentity(userId, said, earlier);
    if (!user.email || user.emailFrom === key) this.takeEmailFrom(user, key, identity);
    this.saveUser(user);
    return { status: 200, data: { user: this.profileOf(user) } };
  }

  // `asked`: the ID of the sign-in, or its service when only one of that service is linked. The session that asks stays.
  async unlinkIdentity(userId: string, asked: string, sessionId?: string): Promise<StoreResult<{ user: UserProfile }>> {
    const user = this.userOf(userId);
    if (!user) return NO_ACCOUNT;
    const all = this.identitiesOf(userId);
    const found = all.filter(({ identity }) => identity.id === asked || identity.providerKey === asked);
    if (!found.length) return { status: 404, errors: 'linked provider not found' };
    if (found.length > 1) return { status: 409, errors: 'more than one sign-in of this service is linked; pass identityId' };
    if (all.length === 1) return { status: 400, errors: 'cannot unlink the only sign-in method on this account' };

    const { key, identity } = found[0]!;
    this.removeIdentity(key, identity);
    if (user.emailFrom === key) {
      const rest = this.identitiesOf(userId);
      const next = rest.find(other => other.identity.email) ?? rest[0]!;
      this.takeEmailFrom(user, next.key, next.identity);
    }
    this.endSessions(user, { via: key, except: sessionId });
    this.saveUser(user);
    return { status: 200, data: { user: this.profileOf(user) } };
  }

  private identityBy(providerKey: string, email: string): { key: string; identity: IdentityRecord; user: UserRecord } | null {
    const key = this.kv.get<string>(emailStorageKey(providerKey, email));
    const identity = key ? this.kv.get<IdentityRecord>(key) : undefined;
    const user = identity && this.userOf(identity.userId);
    return user ? { key: key!, identity, user } : null;
  }

  // Someone has a new password, so nobody stays signed in with the old one.
  async passwordChanged(providerKey: string, email?: string): Promise<void> {
    if (!email) return;
    // Who has the new password does not wait for the wrong ones.
    this.kv.delete(await this.limitKey('password', email));
    const found = this.identityBy(providerKey, email);
    if (!found) return;
    this.endSessions(found.user);
    this.saveUser(found.user);
  }

  // --- Limits for one email address ---

  // Also for an address without an account, so the limit does not show who has one. The address itself is not stored:
  // its name here comes from a secret of this store.
  private async limitKey(what: string, email: string): Promise<string> {
    return `limit:${await hmacOf(this.refreshSecret(), `${what}:${email.trim().toLowerCase()}`)}`;
  }

  private limitOf(key: string): LimitRecord | undefined {
    const record = this.kv.get<LimitRecord>(key);
    return record && record.expiresAt > Date.now() ? record : undefined;
  }

  private saveLimit(key: string, record: LimitRecord, isNew: boolean): void {
    this.kv.put(key, record);
    if (isNew) this.endsAt(key, record.expiresAt);
  }

  // Counts before the password is checked. Or many tries at the same moment would all get through.
  async startPasswordTry(email: string): Promise<StoreResult<{ retryAfterSeconds: number }>> {
    const { maxPasswordTries, passwordWaitMs } = this.config();
    const key = await this.limitKey('password', email);
    const record = this.limitOf(key);
    const now = Date.now();
    if (record && record.count >= maxPasswordTries) {
      return { status: 429, errors: 'too many wrong passwords; try again later', data: { retryAfterSeconds: Math.ceil((record.expiresAt - now) / 1000) } };
    }
    this.saveLimit(key, { count: (record?.count ?? 0) + 1, expiresAt: now + passwordWaitMs }, !record);
    await this.wakeWithin(HOUR);
    return { status: 200 };
  }

  // `wasRight` false: the service could not say, so this try does not count. A wrong password needs no call.
  async endPasswordTry(email: string, wasRight: boolean): Promise<void> {
    const key = await this.limitKey('password', email);
    const record = this.limitOf(key);
    if (wasRight || (record && record.count <= 1)) this.kv.delete(key);
    else if (record) this.kv.put(key, { ...record, count: record.count - 1 } satisfies LimitRecord);
  }

  // False: this address got enough emails of this kind.
  async mayEmail(kind: EmailKind, email: string): Promise<boolean> {
    const key = await this.limitKey(kind, email);
    const record = this.limitOf(key);
    if (record && record.count >= this.config().maxEmailsPerHour) return false;
    this.saveLimit(key, { count: (record?.count ?? 0) + 1, expiresAt: record?.expiresAt ?? Date.now() + HOUR }, !record);
    await this.wakeWithin(HOUR);
    return true;
  }

  // --- Sessions ---

  private sessionOf(sessionId: string): SessionRecord | undefined {
    const session = this.kv.get<SessionRecord>(sessionStorageKey(sessionId));
    return session && session.expiresAt > Date.now() ? session : undefined;
  }

  private sessionsOf(userId: string): SessionRecord[] {
    return [...this.kv.list<true>({ prefix: `userSession:${userId}:` })]
      .flatMap(([key]) => this.kv.get<SessionRecord>(sessionStorageKey(key.slice(`userSession:${userId}:`.length))) ?? []);
  }

  private addSession(userId: string, kind: GrantKind, via: string, label?: string): SessionRecord {
    const now = Date.now();
    const session: SessionRecord = {
      id: randomId(kind === GRANT_KIND.cli ? GRANT_ID_PREFIX : WEB_SESSION_PREFIX, 16),
      userId,
      kind,
      via,
      label,
      signedInAt: now,
      lastUsedAt: now,
      count: 1,
      rotatedAt: now,
      expiresAt: now + this.config().refreshTokenMs,
    };
    this.kv.put(sessionStorageKey(session.id), session);
    this.kv.put(`userSession:${userId}:${session.id}`, true);
    this.endsAt(sessionStorageKey(session.id), session.expiresAt);
    return session;
  }

  private endSession(session: SessionRecord): void {
    this.kv.delete(sessionStorageKey(session.id));
    this.kv.delete(`userSession:${session.userId}:${session.id}`);
  }

  // Without `via` it is about everyone who is signed in, so also about commands that were approved and did not start yet.
  // The caller saves the user.
  private endSessions(user: UserRecord, { before = Date.now(), via, except }: { before?: number; via?: string; except?: string } = {}): void {
    if (!via) user.sessionsFrom = Math.max(user.sessionsFrom ?? 0, before);
    for (const session of this.sessionsOf(user.id)) {
      if (session.id !== except && session.signedInAt <= before && (!via || session.via === via)) this.endSession(session);
    }
  }

  // The same token for the same session and number, each time.
  private async refreshTokenOf(sessionId: string, count: number): Promise<string> {
    return `${REFRESH_PREFIX}${sessionId}.${count}.${await hmacOf(this.refreshSecret(), `${sessionId}.${count}`)}`;
  }

  // Null: Goaal never made this one.
  private async readRefreshToken(token: string): Promise<{ sessionId: string; count: number } | null> {
    const match = REFRESH_PATTERN.exec(token);
    if (!match) return null;
    const [, sessionId, count, code] = match as unknown as [string, string, string, string];
    return await hmacMatches(this.refreshSecret(), `${sessionId}.${count}`, code) ? { sessionId, count: Number(count) } : null;
  }

  private async accessTokenOf({ id, userId, kind, label }: Pick<SessionRecord, 'id' | 'userId' | 'kind' | 'label'>): Promise<string> {
    const cfg = this.config();
    const key = await this.signingKey();
    const now = Math.floor(Date.now() / 1000);
    const claims: AuthTokenClaims = {
      iss: cfg.issuer,
      aud: cfg.audience,
      sub: userId,
      iat: now,
      exp: now + cfg.accessTokenSeconds,
      jti: randomToken(16),
      sid: id,
      kind,
      ...(kind === GRANT_KIND.cli ? { device: await deviceOf(label) } : {}),
    };
    return signJwt(claims as unknown as Record<string, unknown>, key.privateJwk, key.kid);
  }

  private async tokensOf(user: UserRecord, session: SessionRecord): Promise<StoreResult<TokenBundle>> {
    const { id, kind, count } = session;
    const accessToken = await this.accessTokenOf(session);
    const refreshToken = await this.refreshTokenOf(id, count);
    await this.wakeWithin(HOUR);
    // It can end while the tokens are being made.
    if (!this.sessionOf(id)) return { status: 401, errors: 'this session has ended' };
    return {
      status: 200,
      data: {
        accessToken,
        refreshToken,
        expiresIn: this.config().accessTokenSeconds,
        tokenType: 'Bearer',
        user: this.profileOf(user),
        ...(kind === GRANT_KIND.cli ? { grantId: id } : {}),
      },
    };
  }

  async verifyAccessToken(token: string): Promise<StoreResult<{ user: UserProfile; claims: AuthTokenClaims; signedInAt: number }>> {
    const cfg = this.config();
    const jwks = await this.publicJwks();
    let claims: AuthTokenClaims;
    try {
      const { payload } = await verifyJwt(token, jwks, { issuer: cfg.issuer, audience: cfg.audience });
      claims = payload as unknown as AuthTokenClaims;
    } catch {
      return { status: 401, errors: 'invalid or expired token' };
    }

    const user = this.userOf(claims.sub);
    if (!user) return { status: 401, errors: 'account not found' };
    const session = this.sessionOf(claims.sid);
    if (session?.userId !== user.id) return { status: 401, errors: 'this session has ended' };
    return { status: 200, data: { user: this.profileOf(user), claims, signedInAt: session.checkedAt ?? session.signedInAt } };
  }

  async refreshSession(refreshToken: string): Promise<StoreResult<TokenBundle>> {
    const read = await this.readRefreshToken(refreshToken);
    const session = read && this.sessionOf(read.sessionId);
    const user = session && this.userOf(session.userId);
    if (!read || !session || !user) return ENDED;

    const now = Date.now();
    if (read.count === session.count) {
      session.count++;
      session.rotatedAt = now;
      session.lastUsedAt = now;
      session.expiresAt = now + this.config().refreshTokenMs;
      this.kv.put(sessionStorageKey(session.id), session);
    } else if (read.count !== session.count - 1 || now - session.rotatedAt > this.config().refreshGraceMs) {
      // Two have a token of this session, and one of them may have stolen it.
      this.endSession(session);
      return { status: 401, errors: 'an old refresh token was used again, so this session has ended' };
    }
    // The one before the last, a moment later: a second tab, or the answer got lost. It gets the same token.
    return this.tokensOf(user, session);
  }

  async revokeRefreshToken(refreshToken: string): Promise<StoreResult<{ revoked: boolean }>> {
    const read = await this.readRefreshToken(refreshToken);
    const session = read && this.kv.get<SessionRecord>(sessionStorageKey(read.sessionId));
    if (session) this.endSession(session);
    return { status: 200, data: { revoked: true } };
  }

  // --- Deleting an account ---

  // Which accounts at a sign-in service must be deleted there too.
  subjectsOf(userId: string, kind: ProviderKind): string[] {
    return this.userOf(userId) ? this.identitiesOf(userId).filter(({ identity }) => identity.kind === kind).map(({ identity }) => identity.subject) : [];
  }

  // The account at the service is gone, so this sign-in can't work anymore, also when it was the only one.
  forgetIdentity(userId: string, providerKey: string, subject: string): void {
    const key = identityStorageKey(providerKey, subject);
    const identity = this.kv.get<IdentityRecord>(key);
    if (identity?.userId === userId) this.removeIdentity(key, identity);
  }

  // From here on the account goes, also when the rest is cut off: see finishDeletion.
  async beginDeletion(userId: string, tokens: string[]): Promise<void> {
    if (!tokens.length || !this.userOf(userId)) return;
    this.kv.put(FIREBASE_DELETION + userId, { userId, tokens, startedAt: Date.now() } satisfies DeletionRecord);
    await this.wakeWithin(DELETION_WAIT);
  }

  // Firebase deleted this one.
  deletedAtFirebase(userId: string, subject: string, token: string): void {
    this.forgetIdentity(userId, PROVIDER.firebase, subject);
    this.dropDeletionToken(userId, token);
  }

  // Firebase said no, so the account stays.
  cancelDeletion(userId: string): void {
    this.kv.delete(FIREBASE_DELETION + userId);
  }

  private dropDeletionToken(userId: string, token: string): void {
    const record = this.kv.get<DeletionRecord>(FIREBASE_DELETION + userId);
    if (!record) return;
    const tokens = record.tokens.filter(other => other !== token);
    // The last one stays until the Goaal account is gone too.
    if (tokens.length || this.userOf(userId)) this.kv.put(FIREBASE_DELETION + userId, { ...record, tokens });
    else this.kv.delete(FIREBASE_DELETION + userId);
  }

  // The answer of Firebase got lost, or this service stopped in between. Nobody can sign in with an account that is gone at
  // Firebase, so the person could not finish it themself.
  private async finishDeletion({ userId, tokens, startedAt }: DeletionRecord): Promise<void> {
    const isStarted = this.userOf(userId) !== undefined;
    // The request itself is probably still at it.
    if (isStarted && Date.now() - startedAt < DELETION_WAIT) return this.wakeWithin(DELETION_WAIT);
    if (isStarted) await this.deleteAccount(userId);
    for (const token of tokens) {
      const { status } = await firebaseDeleteAccount(this.config(), token);
      const isUnsure = status === 502 || status === 429;
      if (isUnsure && Date.now() - startedAt < HOUR) { await this.wakeWithin(DELETION_WAIT); continue; }
      // Any other answer: it is gone now, or was already.
      if (status !== 200) logger.error({ route: 'account', error: `firebase account not confirmed as deleted: ${status}` });
      this.dropDeletionToken(userId, token);
    }
    if (!tokens.length) this.cancelDeletion(userId);
  }

  // `goalsDeleted` false: the Goaal server did not answer. Nobody can sign in anymore, and this is tried again each hour.
  async deleteAccount(userId: string): Promise<StoreResult<{ deleted: boolean; goalsDeleted: boolean }>> {
    const user = this.userOf(userId);
    if (!user) return NO_ACCOUNT;
    if (!this.config().serverUrl) return { status: 503, errors: 'SERVER_URL is not set, so the goals can not be deleted' };

    for (const { key, identity } of this.identitiesOf(userId)) this.removeIdentity(key, identity);
    for (const session of this.sessionsOf(userId)) this.endSession(session);
    const now = Date.now();
    this.kv.put(`user:${userId}`, { id: userId, emailVerified: false, createdAt: user.createdAt, updatedAt: now, deleting: true } satisfies UserRecord);
    this.kv.put(`deletion:${userId}`, userId);

    // With tokens left, the alarm asks Firebase again.
    const isUnsure = Boolean(this.kv.get<DeletionRecord>(FIREBASE_DELETION + userId)?.tokens.length);
    if (!isUnsure) this.cancelDeletion(userId);
    await this.wakeWithin(isUnsure ? 5000 : HOUR);
    return { status: 200, data: { deleted: true, goalsDeleted: await this.deleteGoals(userId) } };
  }

  // Asks the Goaal server as this person. The user ID stays until it did it: it is the only name of these goals.
  private async deleteGoals(userId: string): Promise<boolean> {
    try {
      const token = await this.accessTokenOf({ id: 'deletion', userId, kind: GRANT_KIND.web });
      const response = await fetch(`${this.config().serverUrl}/api/account`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(SERVER_TIMEOUT),
      });
      if (!response.ok) throw new Error('refused');
    } catch (error) {
      logger.error({ route: 'account', error: `goals not deleted: ${(error as Error).name}` });
      return false;
    }
    this.kv.delete(`user:${userId}`);
    this.kv.delete(`deletion:${userId}`);
    return true;
  }

  // --- OIDC PKCE state ---

  // `browserSecret` stays in the browser that asked, and is not in the address of the service. So nobody can start
  // a sign-in and let someone else finish it.
  async createOidcState(redirectUri: string, { linkUserId, again }: { linkUserId?: string; again?: boolean } = {}): Promise<{ state: string; browserSecret: string; codeVerifier: string; nonce: string }> {
    const state = randomToken(24);
    const browserSecret = randomToken(32);
    const codeVerifier = randomToken(32);
    const nonce = randomToken(16);
    const browserSecretHash = await hashToken(browserSecret);
    const now = Date.now();
    const key = `oidcState:${state}`;
    this.kv.put(key, {
      state,
      browserSecretHash,
      codeVerifier,
      nonce,
      redirectUri,
      linkUserId,
      again,
      createdAt: now,
      expiresAt: now + this.config().oidcStateMs,
    } satisfies OidcStateRecord);
    this.endsAt(key, now + this.config().oidcStateMs);
    await this.wakeWithin(HOUR);
    return { state, browserSecret, codeVerifier, nonce };
  }

  // `userId`: who is signed in, if anyone. A state that is refused still works for the right browser.
  async consumeOidcState(state: string, browserSecret: string, userId?: string): Promise<StoreResult<OidcStateRecord>> {
    const invalid = { status: 400, errors: 'invalid or expired sign-in state' };
    const record = this.kv.get<OidcStateRecord>(`oidcState:${state}`);
    if (!record || !(await tokenMatches(browserSecret, record.browserSecretHash))) return invalid;
    if (record.linkUserId && record.linkUserId !== userId) {
      return { status: 403, errors: 'sign in to the account that you are linking to' };
    }
    if (!this.kv.delete(`oidcState:${state}`) || record.expiresAt <= Date.now()) return invalid;
    return { status: 200, data: record };
  }

  // --- CLI browser sign-in ---

  // `place`: roughly where the command runs, for the person who approves it. It goes with this record.
  async startCliSession(label: string, place?: string): Promise<StoreResult<{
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
      place,
      createdAt: now,
      expiresAt,
    } satisfies CliSessionRecord);
    this.kv.put(`cliCode:${userCode}`, { sessionId, expiresAt });
    this.endsAt(`cliSession:${sessionId}`, expiresAt);
    this.endsAt(`cliCode:${userCode}`, expiresAt);
    await this.wakeWithin(HOUR);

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

  // The command that waits with this code.
  private waitingCli(userCode: string): StoreResult<CliSessionRecord> {
    const code = this.kv.get<{ sessionId: string }>(`cliCode:${userCode}`);
    if (!code) return { status: 404, errors: 'cli code not found' };
    const session = this.kv.get<CliSessionRecord>(`cliSession:${code.sessionId}`);
    if (!session || session.expiresAt <= Date.now()) return { status: 410, errors: 'cli code expired' };
    return { status: 200, data: session };
  }

  // What the person sees before they approve it.
  lookUpCliSession(userCode: string): StoreResult<CliRequestView> {
    const { status, errors, data: session } = this.waitingCli(userCode);
    if (!session) return { status, errors };
    return { status: 200, data: { label: session.label, place: session.place, startedAt: session.createdAt, expiresAt: session.expiresAt } };
  }

  private activeGrantsOf(userId: string): SessionRecord[] {
    const now = Date.now();
    return this.sessionsOf(userId).filter(session => session.kind === GRANT_KIND.cli && session.expiresAt > now);
  }

  async approveCliSession(userId: string, sessionId: string, userCode: string, label?: string): Promise<StoreResult<{ approved: boolean; label: string }>> {
    const user = this.userOf(userId);
    const approver = this.sessionOf(sessionId);
    if (!user || !approver) return NO_ACCOUNT;
    const { status, errors, data: session } = this.waitingCli(userCode);
    if (!session) return { status, errors };
    if (this.activeGrantsOf(userId).length >= this.config().maxCliGrants) {
      return { status: 409, errors: 'too many active cli sessions; revoke an old one first' };
    }

    // Its own sign-in was removed from the account, so what it approves would end at once.
    if (!this.kv.get(approver.via)) return { status: 403, errors: SIGN_IN_AGAIN, data: { signInAgain: true } as never };

    session.approvedUserId = userId;
    session.approvedVia = approver.via;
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
    const asked = this.kv.get<CliSessionRecord>(`cliSession:${sessionId}`);
    if (!asked) return { status: 404, errors: 'cli session not found' };
    if (!(await tokenMatches(pollSecret, asked.pollSecretHash))) {
      return { status: 403, errors: 'invalid poll secret' };
    }

    const session = this.kv.get<CliSessionRecord>(`cliSession:${sessionId}`);
    if (!session || session.expiresAt <= Date.now()) return { status: 410, errors: 'cli session expired' };
    if (!session.approvedUserId || !session.approvedAt) return { status: 200, data: { status: 'pending' } };
    const user = this.userOf(session.approvedUserId);
    if (!user) return NO_ACCOUNT;

    let grant: SessionRecord | undefined;
    if (session.grantId) {
      // The answer got lost, so the command asks again. Once it uses its tokens, this ends.
      grant = this.sessionOf(session.grantId);
      if (!grant || grant.count !== 1) return { status: 404, errors: 'cli session not found' };
    } else {
      if (session.approvedAt <= (user.sessionsFrom ?? 0)) return { status: 410, errors: 'cli session expired' };
      // The sign-in that approved it was removed since, also when it was linked again.
      const via = this.kv.get<IdentityRecord>(session.approvedVia ?? '');
      if (via?.userId !== user.id || via.linkedAt > session.approvedAt) return { status: 410, errors: 'cli session expired' };
      if (this.activeGrantsOf(user.id).length >= this.config().maxCliGrants) {
        return { status: 409, errors: 'too many active cli sessions; revoke an old one first' };
      }
      grant = this.addSession(user.id, GRANT_KIND.cli, session.approvedVia ?? '', session.label);
      session.grantId = grant.id;
      this.kv.put(`cliSession:${sessionId}`, session);
    }

    const tokens = await this.tokensOf(user, grant);
    if (!tokens.data) return { status: tokens.status, errors: tokens.errors };
    return { status: 200, data: { status: 'approved', label: session.label, ...tokens.data, grantId: grant.id } };
  }

  async listCliGrants(userId: string): Promise<StoreResult<{ grants: CliGrantView[] }>> {
    const grants = await Promise.all(this.activeGrantsOf(userId)
      .sort((a, b) => b.signedInAt - a.signedInAt)
      .map(async ({ id, label, signedInAt, lastUsedAt }) => ({ id, device: await deviceOf(label), label: label ?? '', createdAt: signedInAt, lastUsedAt })));
    return { status: 200, data: { grants } };
  }

  async revokeCliGrant(userId: string, grantId: string): Promise<StoreResult<{ revoked: boolean }>> {
    const grant = this.kv.get<SessionRecord>(sessionStorageKey(grantId));
    if (!grant || grant.userId !== userId || grant.kind !== GRANT_KIND.cli) return { status: 404, errors: 'cli grant not found' };
    this.endSession(grant);
    return { status: 200, data: { revoked: true } };
  }
}
