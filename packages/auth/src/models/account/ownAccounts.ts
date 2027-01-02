// Accounts that Goaal keeps itself: an email address with a password, with Google, or with both.
// Part of AuthStore. All operations are synchronous so no other request can interleave.
//
// Someone who signs up only gets an account after opening the email confirmation link.
// Until then it is a temporary sign-up that expires automatically. Codes are stored only as hashes.
import { USER_ID_PREFIX } from '../../constants/index.ts';
import { randomId } from '../../helpers/@crypto.ts';
import type { EmailKind } from '../../types/_enums.ts';
import type { GoogleIdentity, UserProfile } from '../../types/_interface.ts';

export interface UserRecord {
  id: string;
  email: string;
  emailVerified: boolean;
  // Missing when the user has only signed in with Google.
  passwordHash?: string;
  googleSubject?: string;
  displayName?: string;
  createdAt: number;
  updatedAt: number;
  // Every session created before this timestamp was ended (e.g. after a password reset).
  sessionsFrom?: number;
  // Account is deleted for the user; only goals on SERVER_URL still need deletion.
  deleting?: boolean;
}

interface SignUpRecord {
  id: string;
  email: string;
  passwordHash: string;
  displayName?: string;
  againHash?: string;
  expiresAt: number;
}

// `for`: a link in an email, or the token with which a page may request the email again.
export type CodeKind = EmailKind | 'again' | 'againReset';
export type ResendTarget =
  | { kind: 'confirm'; email: string; signUpId?: string }
  | { kind: 'reset'; email: string };
interface CodeRecord {
  for: CodeKind;
  email: string;
  signUpId?: string;
  userId?: string;
  // Password hash at the time the reset link was created; invalidated once password changes.
  passwordHash?: string;
  expiresAt: number;
}

export interface FoundPassword { hash?: string }

const clean = (email: string): string => email.trim().toLowerCase();
export const userKey = (id: string): string => `user:${id}`;
const userEmailKey = (email: string): string => `userEmail:${encodeURIComponent(clean(email))}`;
const userGoogleKey = (subject: string): string => `userGoogle:${encodeURIComponent(subject)}`;
const signUpKey = (id: string): string => `signUp:${id}`;
const signUpEmailKey = (email: string): string => `signUpEmail:${encodeURIComponent(clean(email))}`;
const codeKey = (hash: string): string => `emailCode:${hash}`;

export class OwnAccounts {
  constructor(
    private readonly kv: SyncKvStorage,
    private readonly endsAt: (key: string, time: number) => void,
    private readonly dropDue: (key: string, time: number) => void,
  ) {}

  private live<T extends { expiresAt: number }>(key: string): T | undefined {
    const record = this.kv.get<T>(key);
    return record && record.expiresAt > Date.now() ? record : undefined;
  }

  private putEnding<T extends { expiresAt: number }>(key: string, record: T): void {
    const prev = this.kv.get<{ expiresAt?: number }>(key);
    if (prev?.expiresAt !== undefined) this.dropDue(key, prev.expiresAt);
    this.kv.put(key, record);
    this.endsAt(key, record.expiresAt);
  }

  private deleteEnding(key: string): void {
    const prev = this.kv.get<{ expiresAt?: number }>(key);
    this.kv.delete(key);
    if (prev?.expiresAt !== undefined) this.dropDue(key, prev.expiresAt);
  }

  userOf(userId: string): UserRecord | undefined {
    const user = this.kv.get<UserRecord>(userKey(userId));
    return user?.deleting ? undefined : user;
  }

  userByEmail(email: string): UserRecord | undefined {
    const id = this.kv.get<string>(userEmailKey(email));
    return id ? this.userOf(id) : undefined;
  }

  private userByGoogle(subject: string): UserRecord | undefined {
    const id = this.kv.get<string>(userGoogleKey(subject));
    return id ? this.userOf(id) : undefined;
  }

  private signUpOf(email: string): SignUpRecord | undefined {
    const latest = this.live<{ id: string; expiresAt: number }>(signUpEmailKey(email));
    return latest && this.live<SignUpRecord>(signUpKey(latest.id));
  }

  saveUser(user: UserRecord): UserRecord {
    user.updatedAt = Date.now();
    this.kv.put(userKey(user.id), user);
    this.kv.put(userEmailKey(user.email), user.id);
    if (user.googleSubject) this.kv.put(userGoogleKey(user.googleSubject), user.id);
    return user;
  }

  private addUser(email: string, more: Partial<UserRecord>): UserRecord {
    const now = Date.now();
    return this.saveUser({
      ...more,
      id: randomId(USER_ID_PREFIX, 16),
      email: clean(email),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  profileOf(user: UserRecord): UserProfile {
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.displayName,
      createdAt: user.createdAt,
    };
  }

  // --- Email and password ---

  passwordOf(email: string): FoundPassword {
    const user = this.userByEmail(email);
    return user ? { hash: user.passwordHash } : {};
  }

  // `hash`: the hash that matched the password. Null if the password changed since.
  userWithPassword(email: string, hash: string): UserRecord | null {
    const user = this.userByEmail(email);
    return user?.passwordHash === hash ? user : null;
  }

  // Returns the ID of the pending sign-up, or null if this email already has an account.
  // Each sign-up has its own password and confirmation link so nobody can hijack an unconfirmed sign-up.
  signUp(email: string, passwordHash: string, displayName: string | undefined, expiresAt: number): string | null {
    if (this.userByEmail(email)) return null;
    const id = randomId('new_', 16);
    this.putEnding(signUpKey(id), { id, email: clean(email), passwordHash, displayName, expiresAt } satisfies SignUpRecord);
    this.putEnding(signUpEmailKey(email), { id, expiresAt });
    return id;
  }

  // --- Codes ---

  saveSignUpCode(hash: string, kind: 'confirm' | 'again', signUpId: string, expiresAt: number): string | null {
    const signUp = this.live<SignUpRecord>(signUpKey(signUpId));
    if (!signUp) return null;
    this.putEnding(codeKey(hash), { for: kind, email: signUp.email, signUpId, expiresAt: Math.min(expiresAt, signUp.expiresAt) } satisfies CodeRecord);
    if (kind === 'again') {
      if (signUp.againHash && signUp.againHash !== hash) this.deleteEnding(codeKey(signUp.againHash));
      this.kv.put(signUpKey(signUpId), { ...signUp, againHash: hash } satisfies SignUpRecord);
    }
    return signUp.email;
  }

  // Binds a rate-limited signup emailToken without creating or overwriting a pending sign-up.
  saveAgainCode(hash: string, email: string, expiresAt: number): boolean {
    if (this.userByEmail(email)) return false;
    this.putEnding(codeKey(hash), { for: 'again', email: clean(email), expiresAt } satisfies CodeRecord);
    return true;
  }

  // Binds an opaque resend-reset emailToken for an existing confirmed account.
  saveResetAgainCode(hash: string, email: string, expiresAt: number): boolean {
    const user = this.userByEmail(email);
    if (!user) return false;
    this.putEnding(codeKey(hash), {
      for: 'againReset',
      email: clean(email),
      userId: user.id,
      passwordHash: user.passwordHash,
      expiresAt,
    } satisfies CodeRecord);
    return true;
  }

  resendOf(hash: string): ResendTarget | null {
    const again = this.codeOf(hash, 'again');
    if (again) return { kind: 'confirm', email: again.email, signUpId: again.signUpId };
    const reset = this.codeOf(hash, 'againReset');
    if (reset) return { kind: 'reset', email: reset.email };
    return null;
  }

  // Null if nobody has or wants an account with this email.
  saveResetCode(hash: string, email: string, expiresAt: number): string | null {
    const user = this.userByEmail(email);
    const signUp = user ? undefined : this.signUpOf(email);
    if (!user && !signUp) return null;
    this.putEnding(codeKey(hash), {
      for: 'reset',
      email: clean(email),
      userId: user?.id,
      passwordHash: user?.passwordHash,
      signUpId: signUp?.id,
      expiresAt,
    } satisfies CodeRecord);
    return clean(email);
  }

  codeOf(hash: string, kind: CodeKind): CodeRecord | null {
    const code = this.live<CodeRecord>(codeKey(hash));
    if (code?.for !== kind) return null;
    const user = this.userByEmail(code.email);
    // An account was created since, replaced, or its password changed.
    if (user?.id !== code.userId || user?.passwordHash !== code.passwordHash) return null;
    return code.signUpId && !this.live(signUpKey(code.signUpId)) ? null : code;
  }

  confirm(hash: string): string | null {
    const code = this.codeOf(hash, 'confirm');
    const signUp = code && this.kv.get<SignUpRecord>(signUpKey(code.signUpId!));
    if (!signUp) return null;
    this.deleteEnding(codeKey(hash));
    if (signUp.againHash) this.deleteEnding(codeKey(signUp.againHash));
    this.deleteEnding(signUpKey(signUp.id));
    this.deleteEnding(signUpEmailKey(signUp.email));
    return this.addUser(signUp.email, { passwordHash: signUp.passwordHash, displayName: signUp.displayName }).email;
  }

  // Only the inbox owner receives this link, so resetting also confirms a pending sign-up.
  // Never copies displayName from an unconfirmed sign-up in case a stranger started it.
  reset(hash: string, passwordHash: string): string | null {
    const code = this.codeOf(hash, 'reset');
    if (!code) return null;
    this.deleteEnding(codeKey(hash));
    const user = this.userByEmail(code.email);
    if (user) return this.saveUser({ ...user, passwordHash }).email;
    this.deleteEnding(signUpKey(code.signUpId!));
    this.deleteEnding(signUpEmailKey(code.email));
    return this.addUser(code.email, { passwordHash }).email;
  }

  // --- Google ---

  // One email is one account, with password or Google. Returns 'taken' if this email already
  // has an account and Google does not host mail for it, or it is bound to another Google subject.
  userWithGoogle({ subject, email, isOwner, displayName }: GoogleIdentity): UserRecord | 'taken' {
    const known = this.userByGoogle(subject);
    if (known) return known;
    const user = this.userByEmail(email);
    if (user) {
      if (user.googleSubject || !isOwner) return 'taken';
      return this.saveUser({ ...user, googleSubject: subject, displayName: user.displayName ?? displayName });
    }
    return this.addUser(email, { googleSubject: subject, displayName });
  }

  detachIndexes(user: UserRecord): void {
    if (this.kv.get<string>(userEmailKey(user.email)) === user.id) this.kv.delete(userEmailKey(user.email));
    if (user.googleSubject && this.kv.get<string>(userGoogleKey(user.googleSubject)) === user.id) {
      this.kv.delete(userGoogleKey(user.googleSubject));
    }
    for (const [key, code] of this.kv.list<CodeRecord>({ prefix: 'emailCode:' })) {
      if (code.email === user.email || code.userId === user.id) this.deleteEnding(key);
    }
  }
}
