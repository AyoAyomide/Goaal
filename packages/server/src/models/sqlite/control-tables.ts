// The control database: who people are, which workspaces they may use, and which shard holds each one.
// There is one for the whole server. It holds no goals. All times are milliseconds since 1970.
import type { SqlDatabase } from './database.ts';
import { prepareSchema } from './schema.ts';

const SCHEMA_VERSION = 1;

// moves: the workspaces that are on their way to another shard, until the old shard has forgotten them. Each
// try has a new number, higher than every one before.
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
`;

// Who a sign-in service says someone is: the address of the service, and their ID there. Never an email.
export interface Identity { provider: string; subject: string }
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
// Checked here, and only then given to a shard.
export interface Access { workspaceId: string; role: Role }
// What the control database says about a request. It says no with a word and not an error, because
// Cloudflare logs an error that is thrown from one database to the other.
export type Place =
  | { access: Access; shardId: string; no?: undefined }
  // new: this person was never here. moving: ask again soon.
  | { no: 'new' | 'gone' | 'moving' | 'not-found' };

// copied: people use the copy already, and only the old shard must still forget the workspace.
export interface Move { run: number; workspaceId: string; from: string; to: string; copied: boolean }

export interface ControlTables {
  // Without a workspace ID: the person's own workspace.
  find(identity: Identity, workspaceId?: string): Place;
  // The shard for the next new workspace.
  shardForNew(): string;
  // Adds a person with their own workspace, which must be in the shard already. False: they were added
  // a moment ago by another request, and nothing changed.
  add(identity: Identity, workspaceId: string, shardId: string): boolean;

  // Starts to move a workspace, or tries again. Null: it is there already. Only models/move.ts uses these.
  startMove(workspaceId: string, toShardId: string): Move | { no: string } | null;
  // From now on people use the copy. False: a later try has taken over.
  useCopy(run: number): boolean;
  cancelMove(run: number): void;
  endMove(run: number): void;
  unfinishedMoves(startedBefore: number): { workspaceId: string; to: string }[];
}

// An ID is one word for the text search, so that looking in one workspace stays quick.
export const newId = (letter: 'u' | 'w' | 's'): string => letter + crypto.randomUUID().replaceAll('-', '');

// Whether the goals of anyone are in this shard. Then its database must be there.
export const usesShard = (database: SqlDatabase, shardId: string): boolean => database.all('SELECT 1 FROM workspaces WHERE shard_id = ? LIMIT 1', shardId).length > 0;

// Also one that is closed or being moved.
export const hasWorkspace = (database: SqlDatabase, workspaceId: string): boolean => database.all('SELECT 1 FROM workspaces WHERE id = ?', workspaceId).length > 0;

export function createControlTables(database: SqlDatabase, shardCount: number): ControlTables {
  prepareSchema(database, SCHEMA_VERSION, CONTROL_SCHEMA);
  database.transaction('write', () => {
    for (let number = 0; number < shardCount; number++) {
      database.run('INSERT OR IGNORE INTO shards (id, created_at) VALUES (?, ?)', `shard_${number}`, Date.now());
    }
  });

  const userOf = ({ provider, subject }: Identity) => database.all<{ id: string; status: string }>(
    'SELECT users.id, users.status FROM sign_ins JOIN users ON users.id = sign_ins.user_id WHERE provider = ? AND provider_subject = ?', provider, subject)[0];

  return {
    find(identity, workspaceId) {
      const user = userOf(identity);
      if (!user) return { no: 'new' };
      if (user.status !== 'active') return { no: 'gone' };
      const [workspace] = database.all<{ id: string; status: string; shardId: string; role: Role }>(`
        SELECT workspaces.id, workspaces.status, workspaces.shard_id AS shardId, members.role
        FROM members JOIN workspaces ON workspaces.id = members.workspace_id
        WHERE members.user_id = ? AND ${workspaceId === undefined ? "kind = 'personal' AND role = 'owner'" : 'workspaces.id = ?'}
        ORDER BY workspaces.created_at, workspaces.id LIMIT 1`, user.id, ...(workspaceId === undefined ? [] : [workspaceId]));
      if (!workspace) return { no: 'not-found' };
      if (workspace.status !== 'active') return { no: workspace.status === 'moving' ? 'moving' : 'gone' };
      return { access: { workspaceId: workspace.id, role: workspace.role }, shardId: workspace.shardId };
    },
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
      database.run("INSERT INTO workspaces (id, kind, name, shard_id, created_at) VALUES (?, 'personal', '', ?, ?)", workspaceId, shardId, now);
      database.run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", workspaceId, userId, now);
      return true;
    }),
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
      return move !== undefined;
    }),
    cancelMove: run => database.transaction('write', () => {
      database.run("UPDATE workspaces SET status = 'active' WHERE id = (SELECT workspace_id FROM moves WHERE run = ?)", run);
      database.run('DELETE FROM moves WHERE run = ?', run);
    }),
    endMove: run => database.run('DELETE FROM moves WHERE run = ?', run),
    unfinishedMoves: startedBefore => database.all('SELECT workspace_id AS workspaceId, to_shard AS "to" FROM moves WHERE started_at <= ? ORDER BY run', startedBefore),
  };
}
