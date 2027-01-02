// What the computers, apps and AI agents that someone connected may do, in the control database. They can do what their
// person can, unless that person gave them less in one place: only read, or only write. Asked at every request, as
// people-tables.ts does for the person.
//
// Each connection has an ID: of the computer as the sign-in service knows it, of the app (appConnection), or AGENT_KEY. It stays
// the same when the computer or app connects again. Without a row here, it has no limit. Only its person ends a limit: not
// a computer that was removed, and not someone who leaves a place, because both can come back.
import type { Settings } from '../../config.ts';
import { APP_CONNECTION, appConnection } from './app-tables.ts';
import type { SqlDatabase } from './database.ts';
import type { May } from './people-tables.ts';

// No part of the schema version: a database from before gets it when it is opened.
const CONNECTION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS connection_access (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    can_read INTEGER NOT NULL CHECK (can_read IN (0, 1)),
    can_write INTEGER NOT NULL CHECK (can_write IN (0, 1)),
    PRIMARY KEY (user_id, connection_id, workspace_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS connection_access_workspace ON connection_access (workspace_id);
`;

// The key that someone made for their agents. There is one for each person, and a new one keeps the limits of the old one.
export const AGENT_KEY = 'agents';
const ID_PATTERN = /^[\w.~-]{1,128}$/;

export interface ConnectionAccess extends May { id: string }

export interface ConnectionTables {
  // Null: no limit.
  limitOf(userId: string, connectionId: string, workspaceId: string): May | null;
  // Only those with a limit.
  list(userId: string, workspaceId: string): ConnectionAccess[];
  // Both: the limit goes. connections: this person has too many limits here. Only after the person was found in the workspace.
  set(userId: string, workspaceId: string, connectionId: string, may: May): 'not-found' | 'connections' | null;
  has(workspaceId: string): boolean;
  // The apps of a guest get another owner.
  giveApps(fromUserId: string, toUserId: string): void;
}

export function createConnectionTables(database: SqlDatabase, { connections }: Pick<Settings, 'connections'>): ConnectionTables {
  database.exec(CONNECTION_SCHEMA);
  const mayOf = ({ read, write }: { read: number; write: number }): May => ({ read: read === 1, write: write === 1 });
  const limitOf = (userId: string, connectionId: string, workspaceId: string): May | null => {
    const [row] = database.all<{ read: number; write: number }>('SELECT can_read AS read, can_write AS write FROM connection_access WHERE user_id = ? AND connection_id = ? AND workspace_id = ?', userId, connectionId, workspaceId);
    return row ? mayOf(row) : null;
  };

  return {
    limitOf,
    list: (userId, workspaceId) => database.all<{ id: string; read: number; write: number }>('SELECT connection_id AS id, can_read AS read, can_write AS write FROM connection_access WHERE user_id = ? AND workspace_id = ? ORDER BY connection_id', userId, workspaceId)
      .map(row => ({ id: row.id, ...mayOf(row) })),
    set: (userId, workspaceId, id, { read, write }) => database.transaction('write', () => {
      if (!ID_PATTERN.test(id)) return 'not-found';
      // An app can use one workspace only.
      if (id.startsWith(APP_CONNECTION) && !database.all<{ name: string; host: string }>('SELECT name, host FROM apps WHERE user_id = ? AND workspace_id = ?', userId, workspaceId).some(app => appConnection(app) === id)) return 'not-found';
      if (read && write) {
        database.run('DELETE FROM connection_access WHERE user_id = ? AND connection_id = ? AND workspace_id = ?', userId, id, workspaceId);
        return null;
      }
      if (!limitOf(userId, id, workspaceId)) {
        // An old one is never removed to make room: that would give a computer more than it had.
        const [{ count }] = database.all<{ count: number }>('SELECT count(*) AS count FROM connection_access WHERE user_id = ? AND workspace_id = ?', userId, workspaceId);
        if (count >= connections.max) return 'connections';
      }
      database.run(`INSERT INTO connection_access (user_id, connection_id, workspace_id, can_read, can_write) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id, connection_id, workspace_id) DO UPDATE SET can_read = excluded.can_read, can_write = excluded.can_write`, userId, id, workspaceId, Number(read), Number(write));
      return null;
    }),
    has: workspaceId => database.all('SELECT 1 FROM connection_access WHERE workspace_id = ? LIMIT 1', workspaceId).length > 0,
    giveApps: (from, to) => database.run('UPDATE connection_access SET user_id = ? WHERE user_id = ? AND substr(connection_id, 1, ?) = ?', to, from, APP_CONNECTION.length, APP_CONNECTION),
  };
}
