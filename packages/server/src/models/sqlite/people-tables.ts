// Workspaces that people make, who is in them, and what each may do, in the control database. People can be in someone's
// Drafts too: kind 'personal'. Those have no name, and can't be renamed or deleted.
//
// The owner may do everything. Everyone else may read, write, or both: writing does not include reading. This is asked at
// every request, so a change counts from the next one, for the web app, agents, apps and the goaal command.
//
// Someone who left stays in `people` without access, because their name is still on what they wrote.
import type { Settings } from '../../config.ts';
import { cleanName } from '../../shared/member-profile.ts';
import type { SqlDatabase } from './database.ts';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_WORKSPACE_NAME = 200;

// These are no part of the schema version: a database from before gets them when it is opened.
const PEOPLE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS people (
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    can_read INTEGER NOT NULL CHECK (can_read IN (0, 1)),
    can_write INTEGER NOT NULL CHECK (can_write IN (0, 1)),
    left_at INTEGER,
    PRIMARY KEY (workspace_id, user_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS people_user ON people (user_id);

  CREATE TABLE IF NOT EXISTS invite_access (
    invite_id TEXT PRIMARY KEY REFERENCES invites (id) ON DELETE CASCADE,
    can_read INTEGER NOT NULL CHECK (can_read IN (0, 1)),
    can_write INTEGER NOT NULL CHECK (can_write IN (0, 1))
  ) STRICT;
`;

export interface May { read: boolean; write: boolean }
export type Role = 'owner' | 'member';
// `people`: how many are in it. `me`: whose list this is. `owner`: the name of whose Drafts these are, when they are not their own.
export interface WorkspaceRow extends May { me: string; id: string; name: string; kind: 'drafts' | 'workspace'; role: Role; owner?: string; people: number; shardId: string; isMoving: boolean }
export interface Person extends May { id: string; name: string; role: Role; joinedAt: number }
export interface Invite extends May { id: string; createdAt: number; expiresAt: number }
export interface People { me: string; people: Person[]; invites: Invite[] }
// Who is or was in a workspace with others. `names`: by the ID of each person.
export interface Everyone { me: string; owner: string; names: Record<string, string> }

// Why the control database says no. The gateway has the words for it.
export type No = 'not-found' | 'owner-only' | 'moving' | 'full' | 'name' | 'invite' | 'already' | 'access' | 'too-many' | 'drafts' | 'connections';

export interface PeopleTables {
  list(userId: string): WorkspaceRow[];
  // Null: they are not in it.
  accessOf(workspaceId: string, userId: string): May | null;
  // Undefined: nobody else was ever in it.
  everyone(workspaceId: string, userId: string): Everyone | undefined;
  // The workspace is in the shard already.
  make(userId: string, workspaceId: string, shardId: string, name: string): No | null;
  rename(userId: string, workspaceId: string, name: string): No | null;
  // Closes it for everyone. What is in it must then be removed from its shard. `name`: what the owner typed to be sure.
  close(userId: string, workspaceId: string, name: string): { shardId: string } | No;

  people(userId: string, workspaceId: string): People | No;
  setPerson(userId: string, workspaceId: string, personId: string, change: Partial<May> & { name?: string }): No | null;
  // The owner removes someone, or someone leaves.
  removePerson(userId: string, workspaceId: string, personId: string): No | null;
  // `name`: how the others see the owner.
  invite(userId: string, workspaceId: string, codeHash: string, may: May, name: string): { id: string; expiresAt: number } | No;
  endInvite(userId: string, workspaceId: string, inviteId: string): No | null;
  look(codeHash: string): (May & { workspace: string; kind: WorkspaceRow['kind']; from: string; expiresAt: number }) | 'invite';
  accept(userId: string, codeHash: string, name: string): { workspaceId: string } | No;
  // Someone who deletes their account is not in the workspaces of others anymore.
  leaveAll(userId: string): void;
  // Whether someone else is in it, or can come with an invite.
  isShared(workspaceId: string): boolean;
}

export function createPeopleTables(database: SqlDatabase, { maxWorkspaces, people: limits }: Pick<Settings, 'maxWorkspaces' | 'people'>): PeopleTables {
  database.exec(PEOPLE_SCHEMA);
  const change = <T>(action: () => T): T => database.transaction('write', action);
  const isTrue = (value: unknown): boolean => value === 1;

  interface Found { kind: string; name: string; status: string; shardId: string; role: string }
  const find = (workspaceId: string, userId: string): Found | undefined => database.all<Found & Record<string, string>>(`
    SELECT kind, name, status, shard_id AS shardId, role FROM members JOIN workspaces ON workspaces.id = workspace_id
    WHERE workspace_id = ? AND user_id = ? AND status IN ('active', 'moving')`, workspaceId, userId)[0];
  const kindOf = (kind: string | undefined): WorkspaceRow['kind'] => kind === 'personal' ? 'drafts' : 'workspace';
  // For what only the owner may do.
  function owned(workspaceId: string, userId: string): Found | No {
    const found = find(workspaceId, userId);
    if (!found) return 'not-found';
    return found.role === 'owner' ? found : 'owner-only';
  }
  // And nobody with Drafts.
  function ownedWorkspace(workspaceId: string, userId: string): Found | No {
    const found = owned(workspaceId, userId);
    return typeof found !== 'string' && found.kind === 'personal' ? 'drafts' : found;
  }
  const savePerson = (workspaceId: string, userId: string, name: string, { read, write }: May): void => database.run(`INSERT INTO people (workspace_id, user_id, name, can_read, can_write) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET name = excluded.name, can_read = excluded.can_read, can_write = excluded.can_write, left_at = NULL`, workspaceId, userId, name, Number(read), Number(write));
  const removeOldInvites = (now: number): void => database.run('DELETE FROM invites WHERE expires_at <= ? OR accepted_at IS NOT NULL', now);
  const inviteOf = (codeHash: string, now: number) => database.all<{ id: string; workspaceId: string; workspace: string; kind: string; read: number; write: number; from: string | null; expiresAt: number }>(`
    SELECT invites.id, invites.workspace_id AS workspaceId, workspaces.name AS workspace, kind, invite_access.can_read AS read, invite_access.can_write AS write, people.name AS "from", invites.expires_at AS expiresAt
    FROM invites JOIN invite_access ON invite_id = invites.id JOIN workspaces ON workspaces.id = invites.workspace_id
      LEFT JOIN people ON people.workspace_id = invites.workspace_id AND people.user_id = created_by
    WHERE token_hash = ? AND accepted_at IS NULL AND invites.expires_at > ? AND workspaces.status IN ('active', 'moving')`, codeHash, now)[0];

  return {
    list: userId => database.all<Record<string, string & number>>(`
      SELECT workspaces.id, workspaces.name, kind, workspaces.status, shard_id AS shardId, role, can_read AS read, can_write AS write,
        (SELECT count(*) FROM members AS others WHERE others.workspace_id = workspaces.id) AS people,
        (SELECT owners.name FROM people AS owners JOIN members AS owning USING (workspace_id, user_id) WHERE owners.workspace_id = workspaces.id AND owning.role = 'owner') AS owner
      FROM members JOIN workspaces ON workspaces.id = members.workspace_id LEFT JOIN people ON people.workspace_id = members.workspace_id AND people.user_id = members.user_id
      WHERE members.user_id = ? AND workspaces.status IN ('active', 'moving') ORDER BY kind = 'personal' AND role = 'owner' DESC, joined_at, workspaces.id`, userId).map(row => {
      const isOwner = row.role === 'owner';
      return {
        me: userId, id: row.id!, name: row.name!, kind: kindOf(row.kind), role: isOwner ? 'owner' : 'member', ...(row.kind === 'personal' && !isOwner ? { owner: row.owner ?? '' } : {}),
        read: isOwner || isTrue(row.read), write: isOwner || isTrue(row.write), people: row.people!, shardId: row.shardId!, isMoving: row.status === 'moving',
      };
    }),
    accessOf(workspaceId, userId) {
      const [row] = database.all<{ role: string; read: number | null; write: number | null }>(`SELECT role, can_read AS read, can_write AS write
        FROM members LEFT JOIN people USING (workspace_id, user_id) WHERE workspace_id = ? AND user_id = ?`, workspaceId, userId);
      if (!row) return null;
      return row.role === 'owner' ? { read: true, write: true } : { read: isTrue(row.read), write: isTrue(row.write) };
    },
    everyone(workspaceId, userId) {
      const rows = database.all<{ id: string; name: string; isOwner: number }>(`SELECT user_id AS id, name,
        EXISTS (SELECT 1 FROM members WHERE members.workspace_id = people.workspace_id AND members.user_id = people.user_id AND role = 'owner') AS isOwner
        FROM people WHERE workspace_id = ?`, workspaceId);
      const owner = rows.find(row => row.isOwner);
      return owner && rows.length > 1 ? { me: userId, owner: owner.id, names: Object.fromEntries(rows.map(({ id, name }) => [id, name])) } : undefined;
    },
    make: (userId, workspaceId, shardId, name) => change(() => {
      const [{ own }] = database.all<{ own: number }>("SELECT count(*) AS own FROM members JOIN workspaces ON workspaces.id = workspace_id WHERE user_id = ? AND role = 'owner' AND kind = 'team' AND status <> 'deleting'", userId);
      if (own >= maxWorkspaces) return 'full';
      const now = Date.now();
      database.run("INSERT INTO workspaces (id, kind, name, shard_id, created_at) VALUES (?, 'team', ?, ?, ?)", workspaceId, name, shardId, now);
      database.run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", workspaceId, userId, now);
      return null;
    }),
    rename: (userId, workspaceId, name) => change(() => {
      const found = ownedWorkspace(workspaceId, userId);
      if (typeof found === 'string') return found;
      database.run('UPDATE workspaces SET name = ? WHERE id = ?', name, workspaceId);
      return null;
    }),
    close: (userId, workspaceId, name) => change(() => {
      const found = ownedWorkspace(workspaceId, userId);
      if (typeof found === 'string') return found;
      if (found.name !== name) return 'name';
      if (found.status === 'moving') return 'moving';
      database.run("UPDATE workspaces SET status = 'deleting' WHERE id = ?", workspaceId);
      return { shardId: found.shardId };
    }),

    people(userId, workspaceId) {
      const found = find(workspaceId, userId);
      if (!found) return 'not-found';
      const now = Date.now();
      const isOwner = found.role === 'owner';
      const all = database.all<{ id: string; name: string | null; role: string; read: number | null; write: number | null; joinedAt: number }>(`
        SELECT members.user_id AS id, name, role, can_read AS read, can_write AS write, joined_at AS joinedAt
        FROM members LEFT JOIN people USING (workspace_id, user_id) WHERE workspace_id = ? ORDER BY role = 'owner' DESC, joined_at, members.user_id`, workspaceId)
        .map((row): Person => ({ id: row.id, name: row.name ?? '', role: row.role === 'owner' ? 'owner' : 'member', read: row.role === 'owner' || isTrue(row.read), write: row.role === 'owner' || isTrue(row.write), joinedAt: row.joinedAt }));
      const mayLook = all.find(person => person.id === userId)!.read;
      return {
        me: userId,
        people: mayLook ? all : all.filter(person => person.id === userId || person.role === 'owner'),
        invites: !isOwner ? [] : database.all<{ id: string; read: number; write: number; createdAt: number; expiresAt: number }>(`SELECT id, can_read AS read, can_write AS write, created_at AS createdAt, expires_at AS expiresAt
          FROM invites JOIN invite_access ON invite_id = id WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at, id`, workspaceId, now)
          .map(row => ({ ...row, read: isTrue(row.read), write: isTrue(row.write) })),
      };
    },
    setPerson: (userId, workspaceId, personId, { read, write, name }) => change(() => {
      const found = find(workspaceId, userId);
      if (!found) return 'not-found';
      const isOwner = found.role === 'owner';
      const isSelf = personId === userId;
      const setsAccess = read !== undefined || write !== undefined;
      // Nobody changes their own access, or the name of someone else.
      if ((setsAccess && (!isOwner || isSelf)) || (name !== undefined && !isSelf)) return 'owner-only';
      const person = find(workspaceId, personId);
      if (!person) return 'not-found';
      if (name !== undefined) {
        // The owner has no row until they invite someone.
        if (isOwner) savePerson(workspaceId, userId, name, { read: true, write: true });
        else database.run('UPDATE people SET name = ? WHERE workspace_id = ? AND user_id = ?', name, workspaceId, userId);
      }
      if (setsAccess) {
        const [old] = database.all<{ read: number; write: number }>('SELECT can_read AS read, can_write AS write FROM people WHERE workspace_id = ? AND user_id = ?', workspaceId, personId);
        const next = { read: read ?? isTrue(old?.read), write: write ?? isTrue(old?.write) };
        if (!next.read && !next.write) return 'access';
        database.run('UPDATE people SET can_read = ?, can_write = ? WHERE workspace_id = ? AND user_id = ?', Number(next.read), Number(next.write), workspaceId, personId);
      }
      return null;
    }),
    removePerson: (userId, workspaceId, personId) => change(() => {
      const found = find(workspaceId, userId);
      if (!found) return 'not-found';
      if (found.role !== 'owner' && personId !== userId) return 'owner-only';
      const person = find(workspaceId, personId);
      if (!person) return 'not-found';
      if (person.role === 'owner') return 'owner-only';
      database.run('DELETE FROM members WHERE workspace_id = ? AND user_id = ?', workspaceId, personId);
      database.run('UPDATE people SET can_read = 0, can_write = 0, left_at = ? WHERE workspace_id = ? AND user_id = ?', Date.now(), workspaceId, personId);
      // An app can only use this workspace. Their key for agents works for their other ones.
      for (const table of ['apps', 'app_codes']) database.run(`DELETE FROM ${table} WHERE workspace_id = ? AND user_id = ?`, workspaceId, personId);
      return null;
    }),
    invite: (userId, workspaceId, codeHash, may, name) => change(() => {
      const found = owned(workspaceId, userId);
      if (typeof found === 'string') return found;
      const now = Date.now();
      removeOldInvites(now);
      const [{ open }] = database.all<{ open: number }>('SELECT count(*) AS open FROM invites WHERE workspace_id = ?', workspaceId);
      const [{ joined }] = database.all<{ joined: number }>('SELECT count(*) AS joined FROM members WHERE workspace_id = ?', workspaceId);
      if (joined + open >= limits.max) return 'too-many';
      savePerson(workspaceId, userId, name, { read: true, write: true });
      const [id, expiresAt] = [`i${crypto.randomUUID().replaceAll('-', '')}`, now + limits.inviteDays * DAY];
      database.run("INSERT INTO invites (id, workspace_id, created_by, role, token_hash, expires_at, created_at) VALUES (?, ?, ?, 'member', ?, ?, ?)", id, workspaceId, userId, codeHash, expiresAt, now);
      database.run('INSERT INTO invite_access (invite_id, can_read, can_write) VALUES (?, ?, ?)', id, Number(may.read), Number(may.write));
      return { id, expiresAt };
    }),
    endInvite: (userId, workspaceId, inviteId) => change(() => {
      const found = owned(workspaceId, userId);
      if (typeof found === 'string') return found;
      database.run('DELETE FROM invites WHERE id = ? AND workspace_id = ?', inviteId, workspaceId);
      return null;
    }),
    look(codeHash) {
      const invite = inviteOf(codeHash, Date.now());
      return invite ? { workspace: invite.workspace, kind: kindOf(invite.kind), from: invite.from ?? '', read: isTrue(invite.read), write: isTrue(invite.write), expiresAt: invite.expiresAt } : 'invite';
    },
    accept: (userId, codeHash, name) => change(() => {
      const now = Date.now();
      const invite = inviteOf(codeHash, now);
      if (!invite) return 'invite';
      const { id, workspaceId } = invite;
      // The code still works for the person it was for.
      if (find(workspaceId, userId)) return 'already';
      const [{ joined }] = database.all<{ joined: number }>('SELECT count(*) AS joined FROM members WHERE workspace_id = ?', workspaceId);
      if (joined >= limits.max) return 'too-many';
      database.run('DELETE FROM invites WHERE id = ?', id);
      database.run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", workspaceId, userId, now);
      savePerson(workspaceId, userId, name, { read: isTrue(invite.read), write: isTrue(invite.write) });
      return { workspaceId };
    }),
    leaveAll(userId) {
      database.run("DELETE FROM members WHERE user_id = ? AND role <> 'owner'", userId);
      database.run("UPDATE people SET name = '', can_read = 0, can_write = 0, left_at = coalesce(left_at, ?) WHERE user_id = ?", Date.now(), userId);
    },
    isShared: workspaceId => database.all(`SELECT 1 FROM members WHERE workspace_id = ? AND role <> 'owner'
      UNION ALL SELECT 1 FROM invites WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? LIMIT 1`, workspaceId, workspaceId, Date.now()).length > 0,
  };
}

// The name of a person or a workspace, as it is stored. '': none was given.
export const personName = cleanName;
export function workspaceNameOf(value: unknown): string {
  // One line, without characters that hide or turn text around.
  return typeof value === 'string' ? value.replace(/[\s\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/gu, ' ').trim().slice(0, MAX_WORKSPACE_NAME).trim() : '';
}
