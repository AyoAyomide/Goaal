// The control database: who people are, which workspaces they may use, and which shard holds each one.
// There is one for the whole server. It holds no goals. All times are milliseconds since 1970.
import { createHash } from 'node:crypto';
import type { Settings } from '../../config.ts';
import { appConnection, createAppTables } from './app-tables.ts';
import type { AskingApp, ConnectedApp, TokenPair } from './app-tables.ts';
import { AGENT_KEY, createConnectionTables } from './connection-tables.ts';
import type { ConnectionAccess } from './connection-tables.ts';
import type { SqlDatabase } from './database.ts';
import { createSocketTables } from './socket-tables.ts';
import type { SocketTables } from './socket-tables.ts';
import { createPeopleTables } from './people-tables.ts';
import type { Everyone, May, No, People, PeopleTables, Role, WorkspaceRow } from './people-tables.ts';
import { prepareSchema } from './schema.ts';

const SCHEMA_VERSION = 1;
const AGENT_SCOPES = '["agent"]';
const DAY = 24 * 60 * 60 * 1000;

// moves: the workspaces that are on their way to another shard, until the old shard has forgotten them. Each
// try has a new number, higher than every one before.
// new_guests: how many guests began today at each address. Addresses are only here as a hash with the salt of
// that day, and both are removed after it. So nobody can find out later who was here.
const CONTROL_SCHEMA = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT,
    display_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleting')),
    is_guest INTEGER NOT NULL DEFAULT 0 CHECK (is_guest IN (0, 1)),
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    CHECK (is_guest = (expires_at IS NOT NULL))
  ) STRICT;
  CREATE INDEX users_expiry ON users (expires_at) WHERE is_guest = 1;

  CREATE TABLE sign_ins (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_subject TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (provider, provider_subject)
  ) STRICT;
  CREATE INDEX sign_ins_user ON sign_ins (user_id);

  CREATE TABLE shards (
    id TEXT PRIMARY KEY,
    accepts_new INTEGER NOT NULL DEFAULT 1 CHECK (accepts_new IN (0, 1)),
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
    name TEXT NOT NULL,
    shard_id TEXT NOT NULL REFERENCES shards (id),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'moving', 'archived', 'deleting')),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX workspaces_shard ON workspaces (shard_id, status);

  CREATE TABLE moves (
    run INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces (id) ON DELETE CASCADE,
    from_shard TEXT NOT NULL REFERENCES shards (id),
    to_shard TEXT NOT NULL REFERENCES shards (id),
    started_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE members (
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, user_id)
  ) STRICT;
  CREATE INDEX members_user ON members (user_id);

  CREATE TABLE access_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL DEFAULT '[]',
    last_used_at INTEGER,
    expires_at INTEGER,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX access_tokens_user ON access_tokens (user_id);
  CREATE INDEX access_tokens_workspace ON access_tokens (workspace_id);

  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
    email TEXT,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX invites_workspace ON invites (workspace_id);

  CREATE TABLE share_codes (
    code_hash TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK (target_type IN ('goal', 'chat', 'workspace')),
    target_id TEXT NOT NULL,
    expires_at INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX share_codes_workspace ON share_codes (workspace_id);

  CREATE TABLE guest_days (day INTEGER PRIMARY KEY, salt TEXT NOT NULL) STRICT;
  CREATE TABLE new_guests (
    day INTEGER NOT NULL REFERENCES guest_days (day) ON DELETE CASCADE,
    address_hash TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (day, address_hash)
  ) STRICT;
`;

// Who a sign-in service says someone is: the name of the service (GOAAL_AUTH_NAME, or its address), and their ID there.
// Never an email. `isCommand`: it is their goaal command, which may use the goals, but not the account.
// `computer`: which computer of theirs asks, for the goaal command.
export interface Identity { provider: string; subject: string; isCommand?: boolean; computer?: string }
// Who a request is from: someone who signed in, or whoever has one of Goaal's own tokens, such as a guest and
// their agents.
export type Who = Identity | { tokenHash: string };
export const keyOf = (who: Who): string => 'tokenHash' in who ? who.tokenHash : JSON.stringify([who.provider, who.subject]);

const USER_KEY_CACHE_MAX = 10_000;
const USER_KEY_CACHE_MS = 60_000;

// Resolves a stable per-user rate-limit key so rotating OAuth/app tokens share one bucket per user.
export function createUserKeyResolver(control: () => { userIdOf(tokenHash: string): string | null | Promise<string | null> }) {
  const cache = new Map<string, { userId: string; until: number }>();
  return async (who: Who): Promise<string> => {
    if (!('tokenHash' in who)) return keyOf(who);
    const now = Date.now();
    const cached = cache.get(who.tokenHash);
    if (cached && cached.until > now) {
      cache.delete(who.tokenHash);
      cache.set(who.tokenHash, cached);
      return `user:${cached.userId}`;
    }
    if (cached) cache.delete(who.tokenHash);
    const userId = await control().userIdOf(who.tokenHash);
    if (!userId) return who.tokenHash;
    if (cache.size >= USER_KEY_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(who.tokenHash, { userId, until: now + USER_KEY_CACHE_MS });
    return `user:${userId}`;
  };
}
// Checked here, and only then given to a shard. A guest can keep less.
// `agent`: the token was made for AI agents, which may use the goals, but not the account.
// `app`: it is an app that the person allowed, such as ChatGPT.
// `folders`: there can be folders. Not in Drafts, where everything starts: kind 'personal'. `name`: missing in their own Drafts.
// `may`: what someone who is not the owner may do. Without it, they may do nothing. `everyone`: only when other people are or
// were in it. `limit`: their person lets this computer, app or agent do only this: see connection-tables.ts.
export interface Access { workspaceId: string; name?: string; role: Role; may?: May; limit?: May; everyone?: Everyone; guest?: true; agent?: true; app?: Pick<ConnectedApp, 'name' | 'host'>; folders?: true }
// What the control database says about a request. It says no with a word and not an error, because
// Cloudflare logs an error that is thrown from one database to the other.
export type Place =
  | { access: Access; shardId: string; no?: undefined }
  // new: this person was never here. ended: the token does not work anymore. moving: ask again soon.
  | { no: 'new' | 'ended' | 'gone' | 'moving' | 'not-found' };

// `expiresAt`: when the goals of a guest are deleted, unless someone uses them before. The first workspace is
// the one that is used when a request names none.
export interface Account { expiresAt: number | null; workspaces: { id: string; name: string; role: Role }[] }

export type KeepGuest = 'first' | 'beside' | 'merged' | 'empty';

// copied: people use the copy already, and only the old shard must still forget the workspace.
export interface Move { run: number; workspaceId: string; from: string; to: string; copied: boolean }

// Tickets for sockets: see socket-tables.ts.
export interface ControlTables extends SocketTables {
  // Without a workspace ID: the person's own workspace. It also moves the end date of a guest, at most once a day.
  find(who: Who, workspaceId?: string): Place;
  // The stable user ID for an active token hash, or null if not active. Used for per-user rate limiting.
  userIdOf(tokenHash: string): string | null;
  // Only after `find` found them.
  account(who: Who): Account;
  // Workspaces and the people in them: see people-tables.ts. `who` must be a person who signed in. ended: they are not.
  workspaces(who: Who): WorkspaceRow[];
  makeWorkspace(who: Who, workspaceId: string, shardId: string, name: string): No | 'ended' | null;
  renameWorkspace(who: Who, workspaceId: string, name: string): No | 'ended' | null;
  closeWorkspace(who: Who, workspaceId: string, name: string): { shardId: string } | No | 'ended';
  people(who: Who, workspaceId: string): People | No | 'ended';
  setPerson(who: Who, workspaceId: string, personId: string, change: Partial<May> & { name?: string }): No | 'ended' | null;
  removePerson(who: Who, workspaceId: string, personId: string): No | 'ended' | null;
  invite(who: Who, workspaceId: string, codeHash: string, may: May, name: string): { id: string; expiresAt: number } | No | 'ended';
  endInvite(who: Who, workspaceId: string, inviteId: string): No | 'ended' | null;
  look(codeHash: string): ReturnType<PeopleTables['look']>;
  accept(who: Who, codeHash: string, name: string): { workspaceId: string } | No | 'ended';
  // Whether someone else is in this workspace, or can come with an invite.
  isShared(workspaceId: string): boolean;
  // What this person lets their own computers, apps and agents do in one workspace. Also for a guest. Only after `find` found it.
  connections(who: Who, workspaceId: string): ConnectionAccess[];
  setConnection(who: Who, workspaceId: string, connectionId: string, may: May): No | 'ended' | null;
  // The shard for the next new workspace.
  shardForNew(): string;
  // Adds a person with their own workspace, which must be in the shard already. False: they were added
  // a moment ago by another request, and nothing changed.
  add(identity: Identity, workspaceId: string, shardId: string): boolean;

  // Since when AI agents have access of their own, or null. Only after `find` found the person, as the next one.
  agentsSince(who: Who): number | null;
  // Gives agents a new token instead of the one they have. Null: only ends that one.
  setAgents(who: Who, tokenHash: string | null): void;

  // The apps that this person connected: see app-tables.ts. Only after `find` found the person.
  apps(who: Who): ConnectedApp[];
  addCode(who: Who, workspaceId: string, codeHash: string, app: AskingApp): 'ended' | 'full' | null;
  endApps(who: Who, id?: string): void;
  // An app itself asks for these two.
  useCode(codeHash: string, pair: TokenPair): boolean;
  renewApp(renewHash: string, clientHash: string, pair: TokenPair): boolean;

  // Counts a new guest from this address, or says why there can't be one.
  countGuest(address: string): 'off' | 'too-many' | null;
  // The workspace must be in the shard already. Answers when the guest's goals will be deleted.
  addGuest(tokenHash: string, workspaceId: string, shardId: string): number;
  // Gives what a guest has to the person who signed in, and ends the guest's token. Someone new becomes that guest. For an
  // account that exists, `how` says what happens. first: it has no goals, so these become its Drafts. beside: they become
  // a workspace. merged: the goals are in its Drafts already, and the apps follow. empty: there is nothing to give.
  // full: the account has too many workspaces, and nothing changed. beside: nothing changed, because its Drafts must stay what
  // they are. Other people are in them, or a computer has a limit there. Fine to ask twice.
  keepGuest(identity: Identity, tokenHash: string, how: KeepGuest): 'ended' | 'gone' | 'full' | 'beside' | null;
  // Or whether something still has to be cleared: see closeGuests.
  hasGuests(): boolean;
  // Closes one guest now, and ends the token. Answers with their workspaces to clear, as closeGuests does.
  // ended: the token does not work. user: someone who signed in, and not a guest.
  closeGuest(tokenHash: string): { workspaceId: string; shardId: string }[] | 'ended' | 'user';
  // The same for someone who signed in, with all workspaces of their own. Fine to ask twice, and for someone who was never
  // here. A sign-in token can't be ended here, so the account stays closed until every token from before is over.
  closeUser(identity: Identity): { workspaceId: string; shardId: string }[];
  // Closes the guests whose time is over. Answers with workspaces to clear in their shard, at most `count`: also
  // those that an earlier try did not finish.
  closeGuests(count: number): { workspaceId: string; shardId: string }[];
  // Once its shard has forgotten it. The last workspace of a closed guest takes that guest along.
  removeWorkspace(workspaceId: string): void;
  // One that nothing was ever saved in, once its shard has dropped it. Its owner stays.
  removeUnused(workspaceId: string): void;

  // Starts to move a workspace, or tries again. Null: it is there already. Only models/move.ts uses these.
  startMove(workspaceId: string, toShardId: string): Move | { no: string } | null;
  // From now on people use the copy. False: a later try has taken over.
  useCopy(run: number): boolean;
  cancelMove(run: number): void;
  endMove(run: number): void;
  unfinishedMoves(startedBefore: number): { workspaceId: string; to: string }[];
}

// An ID is one word for the text search, so that looking in one workspace stays quick.
export const newId = (letter: 'u' | 'w' | 's' | 't'): string => letter + crypto.randomUUID().replaceAll('-', '');

// What agents and the goaal command call the Drafts of someone else.
const draftsOf = (owner?: string): string => owner ? `${owner}'s Drafts` : 'Drafts of someone else';

// Whether the goals of anyone are in this shard. Then its database must be there.
export const usesShard = (database: SqlDatabase, shardId: string): boolean => database.all('SELECT 1 FROM workspaces WHERE shard_id = ? LIMIT 1', shardId).length > 0;

// Also one that is closed or being moved.
export const hasWorkspace = (database: SqlDatabase, workspaceId: string): boolean => database.all('SELECT 1 FROM workspaces WHERE id = ?', workspaceId).length > 0;

export function createControlTables(database: SqlDatabase, { shards, guests, maxWorkspaces, people: peopleLimits, apps: appLimits, connections: connectionLimits, news }: Pick<Settings, 'shards' | 'guests' | 'maxWorkspaces' | 'people' | 'apps' | 'connections' | 'news'>): ControlTables {
  prepareSchema(database, SCHEMA_VERSION, CONTROL_SCHEMA);
  const apps = createAppTables(database, { apps: appLimits });
  const people = createPeopleTables(database, { maxWorkspaces, people: peopleLimits });
  const connections = createConnectionTables(database, { connections: connectionLimits });
  // Without sockets nobody asks for a ticket.
  const sockets = createSocketTables(database, { ticketTime: news?.ticketTime ?? 0 });
  database.transaction('write', () => {
    // Until 2.3.1, the goals that a guest kept beside those of the account were a second personal place, with a name.
    // Drafts have none. The index has only those, so that this is fast.
    database.exec("CREATE INDEX IF NOT EXISTS workspaces_second ON workspaces (id) WHERE kind = 'personal' AND name <> ''");
    database.run("UPDATE workspaces SET kind = 'team' WHERE kind = 'personal' AND name <> ''");
    for (let number = 0; number < shards; number++) {
      database.run('INSERT OR IGNORE INTO shards (id, created_at) VALUES (?, ?)', `shard_${number}`, Date.now());
    }
  });

  // `workspaceId`: the only one that an app may use. `connection`: not the person, but a computer, app or agent of theirs.
  interface User { id: string; status: string; expiresAt: number | null; scopes?: string; workspaceId?: string; app?: Access['app']; connection?: string }
  function userOf({ provider, subject, isCommand, computer }: Identity): User | undefined {
    const [user] = database.all<User>(
      'SELECT users.id, users.status, expires_at AS expiresAt FROM sign_ins JOIN users ON users.id = sign_ins.user_id WHERE provider = ? AND provider_subject = ?', provider, subject);
    return user && isCommand && computer !== undefined ? { ...user, connection: computer } : user;
  }
  // Only while the token works. A guest is gone as soon as their time is over, also when nothing is removed yet.
  const ownerOf = (tokenHash: string, now: number) => database.all<User>(`
    SELECT users.id, users.status, users.expires_at AS expiresAt, scopes FROM access_tokens JOIN users ON users.id = user_id
    WHERE token_hash = ? AND revoked_at IS NULL AND status = 'active'
      AND (access_tokens.expires_at IS NULL OR access_tokens.expires_at > ?) AND (users.expires_at IS NULL OR users.expires_at > ?)`, tokenHash, now, now)[0];
  function holderOf(tokenHash: string, now: number): User | undefined {
    const owner = ownerOf(tokenHash, now);
    if (owner) return owner.scopes === AGENT_SCOPES ? { ...owner, connection: AGENT_KEY } : owner;
    const app = apps.holderOfApp(tokenHash, now);
    const [user] = app ? database.all<User>("SELECT id, status, expires_at AS expiresAt FROM users WHERE id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)", app.userId, now) : [];
    return user && { ...user, scopes: AGENT_SCOPES, workspaceId: app!.workspaceId, connection: appConnection(app!), app: { name: app!.name, host: app!.host } };
  }
  const personOf = (who: Who): User | undefined => 'tokenHash' in who ? holderOf(who.tokenHash, Date.now()) : userOf(who);

  // Someone who signed in only has an end date after they deleted their account.
  const isOver = ({ expiresAt }: User, now: number): boolean => expiresAt !== null && expiresAt <= now;

  // A day more than the setting, because the date moves only once a day: so the goals always stay at least that long.
  const endOf = (now: number): number => now + (guests.days + 1) * DAY;

  function addOwner(userId: string, workspaceId: string, shardId: string, now: number): void {
    database.run("INSERT INTO workspaces (id, kind, name, shard_id, created_at) VALUES (?, 'personal', '', ?, ?)", workspaceId, shardId, now);
    database.run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", workspaceId, userId, now);
  }

  // Closes everyone whose time is over, with their workspaces. One that is being moved waits until that is over.
  function closeOld(now: number): void {
    database.run(`UPDATE users SET status = 'deleting' WHERE is_guest = 1 AND expires_at <= ? AND status = 'active'
      AND id NOT IN (SELECT user_id FROM members JOIN workspaces ON workspaces.id = workspace_id WHERE role = 'owner' AND workspaces.status = 'moving')`, now);
    database.run(`UPDATE workspaces SET status = 'deleting' WHERE status = 'active'
      AND id IN (SELECT workspace_id FROM members JOIN users ON users.id = user_id WHERE role = 'owner' AND (users.status = 'deleting' OR (is_guest = 1 AND expires_at <= ?)))`, now);
  }

  // What must be cleared of someone who is closed now.
  const closedOf = (userId: string) => database.all<{ workspaceId: string; shardId: string }>(`SELECT workspaces.id AS workspaceId, shard_id AS shardId FROM workspaces JOIN members ON workspace_id = workspaces.id
    WHERE user_id = ? AND role = 'owner' AND status = 'deleting' AND workspaces.id NOT IN (SELECT workspace_id FROM moves)`, userId);

  // Someone who signed in and is active: workspaces are only for them.
  function signedInUser(who: Who): string | null {
    const user = personOf(who);
    return user && user.status === 'active' && user.expiresAt === null ? user.id : null;
  }
  const forUser = <T>(who: Who, action: (userId: string) => T): T | 'ended' => {
    const userId = signedInUser(who);
    return userId === null ? 'ended' : action(userId);
  };

  return {
    workspaces(who) {
      const user = personOf(who);
      const list = user ? people.list(user.id) : [];
      const { connection } = user ?? {};
      // An app can only use one.
      return (user?.workspaceId === undefined ? list : list.filter(({ id }) => id === user.workspaceId)).map(row => {
        const limit = connection === undefined ? null : connections.limitOf(user!.id, connection, row.id);
        return limit ? { ...row, read: row.read && limit.read, write: row.write && limit.write } : row;
      });
    },
    makeWorkspace: (who, workspaceId, shardId, name) => forUser(who, id => people.make(id, workspaceId, shardId, name)),
    renameWorkspace: (who, workspaceId, name) => forUser(who, id => people.rename(id, workspaceId, name)),
    closeWorkspace: (who, workspaceId, name) => forUser(who, id => people.close(id, workspaceId, name)),
    people: (who, workspaceId) => forUser(who, id => people.people(id, workspaceId)),
    setPerson: (who, workspaceId, personId, change) => forUser(who, id => people.setPerson(id, workspaceId, personId, change)),
    removePerson: (who, workspaceId, personId) => forUser(who, id => people.removePerson(id, workspaceId, personId)),
    invite: (who, workspaceId, codeHash, may, name) => forUser(who, id => people.invite(id, workspaceId, codeHash, may, name)),
    endInvite: (who, workspaceId, inviteId) => forUser(who, id => people.endInvite(id, workspaceId, inviteId)),
    look: people.look,
    accept: (who, codeHash, name) => forUser(who, id => people.accept(id, codeHash, name)),
    isShared: people.isShared,
    connections: (who, workspaceId) => connections.list(personOf(who)?.id ?? '', workspaceId),
    setConnection(who, workspaceId, connectionId, may) {
      const user = personOf(who);
      // Or one could give itself more.
      if (!user || user.connection !== undefined || user.status !== 'active') return 'ended';
      return people.accessOf(workspaceId, user.id) ? connections.set(user.id, workspaceId, connectionId, may) : 'not-found';
    },
    find(who, asked) {
      const now = Date.now();
      const user = 'tokenHash' in who ? holderOf(who.tokenHash, now) : userOf(who);
      if (!user) return { no: 'tokenHash' in who ? 'ended' : 'new' };
      if (user.status !== 'active' || isOver(user, now)) return { no: 'gone' };
      if (user.expiresAt !== null && guests.days && user.expiresAt < endOf(now) - DAY) database.run('UPDATE users SET expires_at = ? WHERE id = ? AND is_guest = 1', endOf(now), user.id);
      if (user.workspaceId !== undefined && asked !== undefined && asked !== user.workspaceId) return { no: 'not-found' };
      const workspaceId = user.workspaceId ?? asked;
      const [workspace] = database.all<{ id: string; kind: string; name: string; status: string; shardId: string; role: string }>(`
        SELECT workspaces.id, kind, name, workspaces.status, workspaces.shard_id AS shardId, members.role
        FROM members JOIN workspaces ON workspaces.id = members.workspace_id
        WHERE members.user_id = ? AND ${workspaceId === undefined ? "kind = 'personal' AND role = 'owner'" : 'workspaces.id = ?'}
        ORDER BY joined_at, workspaces.id LIMIT 1`, user.id, ...(workspaceId === undefined ? [] : [workspaceId]));
      if (!workspace) return { no: 'not-found' };
      const isTeam = workspace.kind === 'team';
      const isOwner = workspace.role === 'owner';
      // Whether a workspace is there is only for whoever is in it.
      if (workspace.status !== 'active') return { no: workspace.status === 'moving' ? 'moving' : isTeam || !isOwner ? 'not-found' : 'gone' };
      const may = isOwner ? undefined : people.accessOf(workspace.id, user.id) ?? undefined;
      const limit = user.connection === undefined ? null : connections.limitOf(user.id, user.connection, workspace.id);
      const everyone = people.everyone(workspace.id, user.id);
      const name = isTeam ? workspace.name : isOwner ? undefined : draftsOf(everyone?.names[everyone.owner]);
      return { access: { workspaceId: workspace.id, ...(name === undefined ? {} : { name }), role: isOwner ? 'owner' : 'member', ...(may ? { may } : {}), ...(limit ? { limit } : {}), ...(everyone ? { everyone } : {}), ...(isTeam ? { folders: true } : {}), ...(user.expiresAt === null ? {} : { guest: true }), ...(user.scopes === AGENT_SCOPES ? { agent: true } : {}), ...(user.app ? { app: user.app } : {}) }, shardId: workspace.shardId };
    },
    userIdOf: tokenHash => holderOf(tokenHash, Date.now())?.id ?? null,
    account(who) {
      const user = personOf(who);
      return {
        expiresAt: user?.expiresAt ?? null,
        // A person's own ones first, and in the order of `find`.
        workspaces: people.list(user?.id ?? '').map(({ id, name, role }) => ({ id, name, role })),
      };
    },
    agentsSince(who) {
      const user = personOf(who);
      return database.all<{ at: number }>('SELECT created_at AS at FROM access_tokens WHERE user_id = ? AND scopes = ? AND revoked_at IS NULL', user?.id ?? '', AGENT_SCOPES)[0]?.at ?? null;
    },
    setAgents: (who, tokenHash) => database.transaction('write', () => {
      const now = Date.now();
      const user = 'tokenHash' in who ? holderOf(who.tokenHash, now) : userOf(who);
      if (!user) return;
      database.run('DELETE FROM access_tokens WHERE user_id = ? AND scopes = ?', user.id, AGENT_SCOPES);
      if (tokenHash) database.run("INSERT INTO access_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES (?, ?, 'AI agents', ?, ?, ?)", newId('t'), user.id, tokenHash, AGENT_SCOPES, now);
    }),
    apps: who => apps.apps(personOf(who)?.id ?? ''),
    addCode(who, workspaceId, codeHash, app) {
      const user = personOf(who);
      return user ? apps.addCode(user.id, workspaceId, codeHash, app) : 'ended';
    },
    endApps(who, id) {
      const user = personOf(who);
      if (user) apps.endApps(user.id, id);
    },
    ...sockets,
    useCode: apps.useCode,
    renewApp: apps.renewApp,
    shardForNew() {
      const [shard] = database.all<{ id: string }>(`SELECT id FROM shards WHERE accepts_new = 1
        ORDER BY (SELECT COUNT(*) FROM workspaces WHERE shard_id = shards.id), created_at, id LIMIT 1`);
      if (!shard) throw new Error('No shard takes new workspaces. Set GOAAL_SHARDS to a higher number.');
      return shard.id;
    },
    add: (identity, workspaceId, shardId) => database.transaction('write', () => {
      if (userOf(identity)) return false;
      const [userId, now] = [newId('u'), Date.now()];
      database.run("INSERT INTO users (id, display_name, created_at) VALUES (?, '', ?)", userId, now);
      database.run('INSERT INTO sign_ins (id, user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?, ?)', newId('s'), userId, identity.provider, identity.subject, now);
      addOwner(userId, workspaceId, shardId, now);
      return true;
    }),
    countGuest: address => database.transaction('write', () => {
      if (!guests.days) return 'off';
      const day = Math.floor(Date.now() / DAY);
      database.run('DELETE FROM guest_days WHERE day < ?', day);
      database.run('INSERT OR IGNORE INTO guest_days (day, salt) VALUES (?, ?)', day, crypto.randomUUID());
      const [{ salt }] = database.all<{ salt: string }>('SELECT salt FROM guest_days WHERE day = ?', day);
      const hash = createHash('sha256').update(`${salt} ${address}`).digest('hex');
      const [found] = database.all<{ count: number }>('SELECT count FROM new_guests WHERE day = ? AND address_hash = ?', day, hash);
      if (found && found.count >= guests.perAddress) return 'too-many';
      database.run('INSERT INTO new_guests (day, address_hash, count) VALUES (?, ?, 1) ON CONFLICT (day, address_hash) DO UPDATE SET count = count + 1', day, hash);
      return null;
    }),
    addGuest: (tokenHash, workspaceId, shardId) => database.transaction('write', () => {
      const [userId, now] = [newId('u'), Date.now()];
      database.run("INSERT INTO users (id, display_name, is_guest, expires_at, created_at) VALUES (?, '', 1, ?, ?)", userId, endOf(now), now);
      database.run("INSERT INTO access_tokens (id, user_id, name, token_hash, created_at) VALUES (?, ?, 'Guest', ?, ?)", newId('t'), userId, tokenHash, now);
      addOwner(userId, workspaceId, shardId, now);
      return endOf(now);
    }),
    keepGuest: (identity, tokenHash, how) => database.transaction('write', () => {
      const now = Date.now();
      const account = userOf(identity);
      if (account && (account.status !== 'active' || isOver(account, now))) return 'gone';
      // An earlier try did it, and its answer got lost.
      if (account && database.all('SELECT 1 FROM access_tokens WHERE token_hash = ? AND user_id = ?', tokenHash, account.id).length) return null;
      const guest = holderOf(tokenHash, now);
      if (!guest || guest.expiresAt === null || guest.scopes === AGENT_SCOPES) return 'ended';
      if (account && (how === 'first' || how === 'beside')) {
        // Each workspace has its own limits, so without this someone could store any amount.
        const [{ own }] = database.all<{ own: number }>("SELECT count(*) AS own FROM members JOIN workspaces ON workspaces.id = workspace_id WHERE user_id = ? AND role = 'owner' AND kind = 'team'", account.id);
        if (own >= maxWorkspaces) return 'full';
      }
      if (account && how === 'first') {
        const [drafts] = database.all<{ id: string }>("SELECT id FROM workspaces JOIN members ON workspace_id = id WHERE user_id = ? AND role = 'owner' AND kind = 'personal'", account.id);
        if (drafts && (people.isShared(drafts.id) || connections.has(drafts.id) || database.all('SELECT 1 FROM apps WHERE workspace_id = ? LIMIT 1', drafts.id).length > 0)) return 'beside';
      }
      // It was made for someone unknown, and could be anywhere.
      database.run('UPDATE access_tokens SET revoked_at = ?, user_id = ? WHERE user_id = ?', now, account?.id ?? guest.id, guest.id);
      if (!account) {
        database.run('UPDATE users SET is_guest = 0, expires_at = NULL WHERE id = ?', guest.id);
        database.run('INSERT INTO sign_ins (id, user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?, ?)', newId('s'), guest.id, identity.provider, identity.subject, now);
      } else if (how === 'empty' || how === 'merged') {
        // An app that the guest connected only just now ends with the guest.
        database.run('UPDATE users SET expires_at = ? WHERE id = ?', now, guest.id);
      } else {
        // Everyone has one place for drafts. The other one becomes a workspace.
        database.run("UPDATE workspaces SET kind = 'team', name = ? WHERE kind = 'personal' AND id IN (SELECT workspace_id FROM members WHERE user_id = ? AND role = 'owner')", how === 'first' ? 'Earlier goals' : 'Guest goals', how === 'first' ? account.id : guest.id);
        database.run('UPDATE members SET user_id = ?, joined_at = ? WHERE user_id = ?', account.id, now, guest.id);
        // They only have access to these goals, so they may go on. With the limits that they had.
        connections.giveApps(guest.id, account.id);
        apps.giveApps(guest.id, account.id);
        database.run('DELETE FROM users WHERE id = ?', guest.id);
      }
      return null;
    }),
    hasGuests: () => database.all("SELECT 1 FROM users WHERE is_guest = 1 UNION ALL SELECT 1 FROM workspaces WHERE status = 'deleting' LIMIT 1").length > 0,
    closeGuest: tokenHash => database.transaction('write', () => {
      const now = Date.now();
      const guest = holderOf(tokenHash, now);
      if (!guest || guest.scopes === AGENT_SCOPES) return 'ended';
      if (guest.expiresAt === null) return 'user';
      // From here the token does not work, also when the workspace is being moved and has to wait.
      database.run('UPDATE users SET expires_at = ? WHERE id = ?', now, guest.id);
      closeOld(now);
      return closedOf(guest.id);
    }),
    closeUser: identity => database.transaction('write', () => {
      const user = userOf(identity);
      if (!user) return [];
      const now = Date.now();
      // From here they are like a guest whose time is over, so everything that removes those removes them too.
      if (user.expiresAt === null) database.run('UPDATE users SET is_guest = 1, expires_at = ?, email = NULL WHERE id = ?', now, user.id);
      people.leaveAll(user.id);
      closeOld(now);
      return closedOf(user.id);
    }),
    closeGuests: count => database.transaction('write', () => {
      const now = Date.now();
      database.run('DELETE FROM guest_days WHERE day < ?', Math.floor(now / DAY));
      closeOld(now);
      // Accounts that were deleted, once no token from before can work anymore.
      database.run("DELETE FROM users WHERE status = 'deleting' AND expires_at <= ? AND id NOT IN (SELECT user_id FROM members WHERE role = 'owner')", now - DAY);
      // After a move, the old shard may still have to forget it. In any order, so that those that fail each time
      // do not keep the others waiting.
      return database.all<{ workspaceId: string; shardId: string }>(`SELECT id AS workspaceId, shard_id AS shardId FROM workspaces
        WHERE status = 'deleting' AND id NOT IN (SELECT workspace_id FROM moves) ORDER BY random() LIMIT ?`, count);
    }),
    removeWorkspace: workspaceId => database.transaction('write', () => {
      const owners = database.all<{ id: string }>("SELECT user_id AS id FROM members WHERE workspace_id = ? AND role = 'owner'", workspaceId);
      database.run("DELETE FROM workspaces WHERE id = ? AND status = 'deleting'", workspaceId);
      // Someone who signed in stays a day, only as an ID: see closeUser.
      for (const { id } of owners) database.run("DELETE FROM users WHERE id = ? AND status = 'deleting' AND id NOT IN (SELECT user_id FROM members WHERE role = 'owner') AND id NOT IN (SELECT user_id FROM sign_ins)", id);
    }),
    removeUnused: workspaceId => database.run("DELETE FROM workspaces WHERE id = ? AND status = 'active'", workspaceId),
    startMove: (workspaceId, to) => database.transaction('write', () => {
      const [workspace] = database.all<{ shardId: string; status: string }>('SELECT shard_id AS shardId, status FROM workspaces WHERE id = ?', workspaceId);
      if (!workspace) return { no: 'Workspace not found.' };
      if (!database.all('SELECT 1 FROM shards WHERE id = ?', to).length) return { no: `There is no ${to}. To add shards, raise GOAAL_SHARDS.` };
      const [open] = database.all<{ from: string; to: string }>('SELECT from_shard AS "from", to_shard AS "to" FROM moves WHERE workspace_id = ?', workspaceId);
      if (open && open.to !== to) return { no: `This workspace is still being moved to ${open.to}. Finish that first.` };
      if (!open && workspace.shardId === to) return null;
      if (!open && workspace.status !== 'active') return { no: 'This workspace is closed.' };
      const from = open?.from ?? workspace.shardId;
      database.run('DELETE FROM moves WHERE workspace_id = ?', workspaceId);
      database.run('INSERT INTO moves (workspace_id, from_shard, to_shard, started_at) VALUES (?, ?, ?, ?)', workspaceId, from, to, Date.now());
      const [{ run }] = database.all<{ run: number }>('SELECT run FROM moves WHERE workspace_id = ?', workspaceId);
      const copied = workspace.shardId === to;
      if (!copied) database.run("UPDATE workspaces SET status = 'moving' WHERE id = ?", workspaceId);
      return { run, workspaceId, from, to, copied };
    }),
    useCopy: run => database.transaction('write', () => {
      const [move] = database.all<{ id: string; to: string }>('SELECT workspace_id AS id, to_shard AS "to" FROM moves WHERE run = ?', run);
      if (move) database.run("UPDATE workspaces SET shard_id = ?, status = 'active' WHERE id = ?", move.to, move.id);
      // Its owner can have ended the account in the meantime.
      closeOld(Date.now());
      return move !== undefined;
    }),
    cancelMove: run => database.transaction('write', () => {
      database.run("UPDATE workspaces SET status = 'active' WHERE id = (SELECT workspace_id FROM moves WHERE run = ?)", run);
      database.run('DELETE FROM moves WHERE run = ?', run);
      closeOld(Date.now());
    }),
    endMove: run => database.run('DELETE FROM moves WHERE run = ?', run),
    unfinishedMoves: startedBefore => database.all('SELECT workspace_id AS workspaceId, to_shard AS "to" FROM moves WHERE started_at <= ? ORDER BY run', startedBefore),
  };
}
