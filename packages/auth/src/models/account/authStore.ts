// Singleton Durable Object (or SQLite store on Node.js) holding Goaal accounts,
// ES256 signing keys, sessions, rate-limit counters, and CLI browser login sessions.
//
// Refresh tokens are not stored: each is an HMAC over the session ID and a counter so
// rotated/reused tokens can be detected without keeping token history.
import { DurableObject } from 'cloudflare:workers';
import {
  GRANT_ID_PREFIX,
  REFRESH_PATTERN,
  REFRESH_PREFIX,
  SESSION_ID_PREFIX,
  WEB_SESSION_PREFIX,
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
import { OwnAccounts, userKey, type FoundPassword, type ResendTarget, type UserRecord } from './ownAccounts.ts';
import { GRANT_KIND, type EmailKind, type GrantKind } from '../../types/_enums.ts';
import type {
  AuthTokenClaims,
  CliGrantView,
  CliRequestView,
  Env,
  GoogleIdentity,
  PublicJwk,
  StoreResult,
  UserProfile,
} from '../../types/_interface.ts';

interface SessionRecord {
  id: string;
  userId: string;
  kind: GrantKind;
  label?: string;
  signedInAt: number;
  // When the person last proved who they are, if earlier than signedInAt (e.g. Google token iat).
  checkedAt?: number;
  lastUsedAt: number;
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
  approvedAt?: number;
  grantId?: string;
}

interface LimitRecord { count: number; expiresAt: number }

// A replaced key stays published until its last access tokens have expired.
interface PublishedKey { jwk: PublicJwk; until?: number }

export interface TokenBundle {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  user: UserProfile;
  // Not a secret. A browser uses it to say which cookie it means: see helpers/@cookies.ts.
  sessionId: string;
  grantId?: string;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;
const MAX_WEB_SESSIONS = 32;
const MAX_SESSION_MS = 90 * DAY;
const CLEANED_AT_ONCE = 1000;
const SERVER_TIMEOUT = 10 * 1000;

const dueKeyOf = (key: string, time: number): string => `due:${String(time).padStart(15, '0')}:${key}`;

const sessionStorageKey = (sessionId: string): string => `session:${sessionId}`;

const ENDED = { status: 401, errors: 'invalid refresh token' } as const;
const NO_ACCOUNT = { status: 404, errors: 'account not found' } as const;

export class AuthStore extends DurableObject<Env> {
  private cachedKey?: StoredSigningKey;
  private own = new OwnAccounts(this.ctx.storage.kv, (key, time) => this.endsAt(key, time), (key, time) => this.kv.delete(dueKeyOf(key, time)));

  private get kv() {
    return this.ctx.storage.kv;
  }

  private config() {
    return serviceConfig(this.env);
  }

  // --- Signing keys ---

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

  // --- Expiring records & alarm ---

  private endsAt(key: string, time: number): void {
    this.kv.put(dueKeyOf(key, time), key);
  }

  private async wakeWithin(time: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + time) await this.ctx.storage.setAlarm(Date.now() + time);
  }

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
    if (hasMore) await this.wakeWithin(1000);
    else if (deletions.length || [...this.kv.list({ prefix: 'due:', limit: 1 })].length) await this.wakeWithin(HOUR);
    for (const [, userId] of deletions) await this.deleteGoals(userId);
  }

  // --- Accounts & sign-in ---

  private startWebSession(user: UserRecord, checkedAt?: number): Promise<StoreResult<TokenBundle>> {
    const session = this.addSession(user.id, GRANT_KIND.web);
    if (checkedAt !== undefined && checkedAt < session.signedInAt) {
      session.checkedAt = checkedAt;
      this.kv.put(sessionStorageKey(session.id), session);
    }
    return this.tokensOf(user, session);
  }

  hasAccount(email: string): boolean {
    return this.own.userByEmail(email) !== undefined;
  }

  passwordHere(email: string): FoundPassword {
    return this.own.passwordOf(email);
  }

  async signInWithPassword(email: string, hash: string): Promise<StoreResult<TokenBundle>> {
    const user = this.own.userWithPassword(email, hash);
    return user ? this.startWebSession(user) : { status: 401, errors: 'invalid credentials' };
  }

  async signInWithGoogle(google: GoogleIdentity, tokenHash: string): Promise<StoreResult<TokenBundle>> {
    const usedKey = `usedGoogle:${tokenHash}`;
    const existing = this.kv.get<{ expiresAt: number }>(usedKey);
    if (existing && existing.expiresAt > Date.now()) {
      return { status: 401, errors: 'invalid google token' };
    }
    const user = this.own.userWithGoogle(google);
    if (user === 'taken') return { status: 409, errors: 'an account with this email already exists; sign in with the password' };
    const expiresAt = Math.max(google.expiresAt, Date.now() + MINUTE);
    this.kv.put(usedKey, { expiresAt });
    this.endsAt(usedKey, expiresAt);
    return this.startWebSession(user, google.checkedAt);
  }

  async signUpHere(email: string, passwordHash: string, displayName: string | undefined, expiresAt: number): Promise<string | null> {
    const id = this.own.signUp(email, passwordHash, displayName, expiresAt);
    if (id) await this.wakeWithin(HOUR);
    return id;
  }

  async saveSignUpCode(hash: string, kind: 'confirm' | 'again', signUpId: string, expiresAt: number): Promise<string | null> {
    const email = this.own.saveSignUpCode(hash, kind, signUpId, expiresAt);
    if (email) await this.wakeWithin(HOUR);
    return email;
  }

  async saveAgainCode(hash: string, email: string, expiresAt: number): Promise<boolean> {
    const saved = this.own.saveAgainCode(hash, email, expiresAt);
    if (saved) await this.wakeWithin(HOUR);
    return saved;
  }

  async saveResetAgainCode(hash: string, email: string, expiresAt: number): Promise<boolean> {
    const saved = this.own.saveResetAgainCode(hash, email, expiresAt);
    if (saved) await this.wakeWithin(HOUR);
    return saved;
  }

  async saveResetCode(hash: string, email: string, expiresAt: number): Promise<string | null> {
    const to = this.own.saveResetCode(hash, email, expiresAt);
    if (to) await this.wakeWithin(HOUR);
    return to;
  }

  resendOfToken(hash: string): ResendTarget | null {
    return this.own.resendOf(hash);
  }

  confirmHere(hash: string): string | null { return this.own.confirm(hash); }
  isResetCode(hash: string): boolean { return this.own.codeOf(hash, 'reset') !== null; }

  // Atomically updates password hash, clears lockout, deletes reset code, and ends all active sessions.
  async resetHere(hash: string, passwordHash: string): Promise<string | null> {
    const code = this.own.codeOf(hash, 'reset');
    if (!code) return null;
    const lockoutKey = await this.limitKey('password', code.email);
    const email = this.own.reset(hash, passwordHash);
    if (!email) return null;
    this.kv.delete(lockoutKey);
    const user = this.own.userByEmail(email);
    if (user) {
      this.endSessions(user, Date.now());
      this.own.saveUser(user);
    }
    return email;
  }

  // --- Per-email limits (HMAC-keyed so raw addresses are never stored) ---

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

  // Counts before verifying the password so concurrent guesses cannot bypass the limit.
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

  async endPasswordTry(email: string, wasRight: boolean): Promise<void> {
    const key = await this.limitKey('password', email);
    const record = this.limitOf(key);
    if (wasRight || (record && record.count <= 1)) this.kv.delete(key);
    else if (record) this.kv.put(key, { ...record, count: record.count - 1 } satisfies LimitRecord);
  }

  async mayEmail(kind: EmailKind, email: string): Promise<boolean> {
    const key = await this.limitKey(kind, email);
    const record = this.limitOf(key);
    if (record && record.count >= this.config().maxEmailsPerHour) return false;
    this.saveLimit(key, { count: (record?.count ?? 0) + 1, expiresAt: record?.expiresAt ?? Date.now() + HOUR }, !record);
    await this.wakeWithin(HOUR);
    return true;
  }

  // --- Sessions & tokens ---

  private sessionOf(sessionId: string): SessionRecord | undefined {
    const session = this.kv.get<SessionRecord>(sessionStorageKey(sessionId));
    return session && session.expiresAt > Date.now() ? session : undefined;
  }

  private sessionsOf(userId: string): SessionRecord[] {
    return [...this.kv.list<true>({ prefix: `userSession:${userId}:` })]
      .flatMap(([key]) => this.kv.get<SessionRecord>(sessionStorageKey(key.slice(`userSession:${userId}:`.length))) ?? []);
  }

  private addSession(userId: string, kind: GrantKind, label?: string): SessionRecord {
    const now = Date.now();
    if (kind === GRANT_KIND.web) {
      const activeWeb: SessionRecord[] = [];
      for (const existing of this.sessionsOf(userId)) {
        if (existing.kind !== GRANT_KIND.web) continue;
        if (existing.expiresAt <= now) this.endSession(existing);
        else activeWeb.push(existing);
      }
      if (activeWeb.length >= MAX_WEB_SESSIONS) {
        activeWeb.sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.signedInAt - b.signedInAt);
        while (activeWeb.length >= MAX_WEB_SESSIONS) this.endSession(activeWeb.shift()!);
      }
    }
    const session: SessionRecord = {
      id: randomId(kind === GRANT_KIND.cli ? GRANT_ID_PREFIX : WEB_SESSION_PREFIX, 16),
      userId,
      kind,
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

  private endSessions(user: UserRecord, before = Date.now()): void {
    user.sessionsFrom = Math.max(user.sessionsFrom ?? 0, before);
    for (const session of this.sessionsOf(user.id)) {
      if (session.signedInAt <= before) this.endSession(session);
    }
  }

  private async refreshTokenOf(sessionId: string, count: number): Promise<string> {
    return `${REFRESH_PREFIX}${sessionId}.${count}.${await hmacOf(this.refreshSecret(), `${sessionId}.${count}`)}`;
  }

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
    // Session may have been revoked while tokens were being signed.
    if (!this.sessionOf(id)) return { status: 401, errors: 'this session has ended' };
    return {
      status: 200,
      data: {
        accessToken,
        refreshToken,
        expiresIn: this.config().accessTokenSeconds,
        tokenType: 'Bearer',
        user: this.own.profileOf(user),
        sessionId: id,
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

    const user = this.own.userOf(claims.sub);
    if (!user) return { status: 401, errors: 'account not found' };
    const session = this.sessionOf(claims.sid);
    if (session?.userId !== user.id) return { status: 401, errors: 'this session has ended' };
    return { status: 200, data: { user: this.own.profileOf(user), claims, signedInAt: session.checkedAt ?? session.signedInAt } };
  }

  // `kind`: where the token came from. One of a browser only works in its cookie, so a copy of it is of no use elsewhere.
  async refreshSession(refreshToken: string, kind: GrantKind): Promise<StoreResult<TokenBundle>> {
    const read = await this.readRefreshToken(refreshToken);
    const session = read && this.sessionOf(read.sessionId);
    const user = session && this.own.userOf(session.userId);
    if (!read || session?.kind !== kind || !user) return ENDED;

    const now = Date.now();
    if (now - session.signedInAt >= MAX_SESSION_MS) {
      this.endSession(session);
      return ENDED;
    }
    if (read.count === session.count) {
      session.count++;
      session.rotatedAt = now;
      session.lastUsedAt = now;
      session.expiresAt = Math.min(now + this.config().refreshTokenMs, session.signedInAt + MAX_SESSION_MS);
      this.kv.put(sessionStorageKey(session.id), session);
    } else if (read.count !== session.count - 1 || now - session.rotatedAt > this.config().refreshGraceMs) {
      // Reuse of an older token outside the grace window ends the session.
      this.endSession(session);
      return { status: 401, errors: 'an old refresh token was used again, so this session has ended' };
    }
    return this.tokensOf(user, session);
  }

  async revokeRefreshToken(refreshToken: string): Promise<StoreResult<{ revoked: boolean }>> {
    const read = await this.readRefreshToken(refreshToken);
    const session = read && this.kv.get<SessionRecord>(sessionStorageKey(read.sessionId));
    if (session) this.endSession(session);
    return { status: 200, data: { revoked: true } };
  }

  // --- Deleting an account ---

  // `goalsDeleted: false` when SERVER_URL did not answer. Nobody can sign in anymore,
  // and the alarm retries deleting the goals each hour until it succeeds.
  async deleteAccount(userId: string): Promise<StoreResult<{ deleted: boolean; goalsDeleted: boolean }>> {
    const user = this.own.userOf(userId);
    if (!user) return NO_ACCOUNT;
    if (!this.config().serverUrl) return { status: 503, errors: 'SERVER_URL is not set, so the goals can not be deleted' };

    this.own.detachIndexes(user);
    for (const session of this.sessionsOf(userId)) this.endSession(session);
    const now = Date.now();
    this.kv.put(userKey(userId), { id: userId, email: '', emailVerified: false, createdAt: user.createdAt, updatedAt: now, deleting: true } satisfies UserRecord);
    this.kv.put(`deletion:${userId}`, userId);

    await this.wakeWithin(HOUR);
    return { status: 200, data: { deleted: true, goalsDeleted: await this.deleteGoals(userId) } };
  }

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
    this.kv.delete(userKey(userId));
    this.kv.delete(`deletion:${userId}`);
    return true;
  }

  // --- CLI browser sign-in ---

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
        authorizeUrl: `${cfg.appUrl}/auth/cli#code=${encodeURIComponent(userCode)}`,
        expiresAt,
      },
    };
  }

  private waitingCli(userCode: string): StoreResult<CliSessionRecord> {
    const code = this.kv.get<{ sessionId: string }>(`cliCode:${userCode}`);
    if (!code) return { status: 404, errors: 'cli code not found' };
    const session = this.kv.get<CliSessionRecord>(`cliSession:${code.sessionId}`);
    if (!session || session.expiresAt <= Date.now()) return { status: 410, errors: 'cli code expired' };
    return { status: 200, data: session };
  }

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
    const user = this.own.userOf(userId);
    const approver = this.sessionOf(sessionId);
    if (!user || !approver) return NO_ACCOUNT;
    const { status, errors, data: session } = this.waitingCli(userCode);
    if (!session) return { status, errors };
    if (this.activeGrantsOf(userId).length >= this.config().maxCliGrants) {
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
    const asked = this.kv.get<CliSessionRecord>(`cliSession:${sessionId}`);
    if (!asked) return { status: 404, errors: 'cli session not found' };
    if (!(await tokenMatches(pollSecret, asked.pollSecretHash))) {
      return { status: 403, errors: 'invalid poll secret' };
    }

    const session = this.kv.get<CliSessionRecord>(`cliSession:${sessionId}`);
    if (!session || session.expiresAt <= Date.now()) return { status: 410, errors: 'cli session expired' };
    if (!session.approvedUserId || !session.approvedAt) return { status: 200, data: { status: 'pending' } };
    const user = this.own.userOf(session.approvedUserId);
    if (!user) return NO_ACCOUNT;

    let grant: SessionRecord | undefined;
    if (session.grantId) {
      // Allows one retry if the response was lost, until the CLI uses its refresh token.
      grant = this.sessionOf(session.grantId);
      if (!grant || grant.count !== 1) return { status: 404, errors: 'cli session not found' };
    } else {
      if (session.approvedAt <= (user.sessionsFrom ?? 0)) return { status: 410, errors: 'cli session expired' };
      if (this.activeGrantsOf(user.id).length >= this.config().maxCliGrants) {
        return { status: 409, errors: 'too many active cli sessions; revoke an old one first' };
      }
      grant = this.addSession(user.id, GRANT_KIND.cli, session.label);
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
