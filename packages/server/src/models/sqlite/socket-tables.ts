// Tickets for the sockets of web pages (models/news.ts), in the control database. A browser can't send its sign-in in a
// header with a socket, and the list of protocols, where it can put something, may end up in the logs of a proxy. So a page
// first asks for a ticket, with its sign-in as always, and only sends that. A ticket opens one socket, and works for some
// seconds. Only its hash is stored.
import type { NewsLimits } from '../../config.ts';
import type { Who } from './control-tables.ts';
import type { SqlDatabase } from './database.ts';

// This is no part of the schema version: an older Goaal ignores it. `until`: when the sign-in itself ends.
const SOCKET_SCHEMA = `
  CREATE TABLE IF NOT EXISTS socket_tickets (
    ticket_hash TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    workspace_id TEXT,
    until INTEGER,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS socket_tickets_expiry ON socket_tickets (expires_at);
`;

export interface SocketTicket { who: Who; until?: number; workspaceId?: string }

export interface SocketTables {
  addTicket(ticketHash: string, ticket: SocketTicket): void;
  // Null: it does not work, or not anymore. It never works again after this.
  useTicket(ticketHash: string): SocketTicket | null;
}

export function createSocketTables(database: SqlDatabase, { ticketTime }: Pick<NewsLimits, 'ticketTime'>): SocketTables {
  database.exec(SOCKET_SCHEMA);
  return {
    addTicket: (ticketHash, { who, until, workspaceId }) => database.transaction('write', () => {
      const now = Date.now();
      database.run('DELETE FROM socket_tickets WHERE expires_at <= ?', now);
      database.run('INSERT INTO socket_tickets (ticket_hash, who, workspace_id, until, expires_at) VALUES (?, ?, ?, ?, ?)',
        ticketHash, JSON.stringify(who), workspaceId ?? null, until ?? null, now + ticketTime);
    }),
    useTicket: ticketHash => database.transaction('write', () => {
      const [found] = database.all<{ who: string; workspaceId: string | null; until: number | null; expiresAt: number }>(
        'SELECT who, workspace_id AS workspaceId, until, expires_at AS expiresAt FROM socket_tickets WHERE ticket_hash = ?', ticketHash);
      if (!found) return null;
      database.run('DELETE FROM socket_tickets WHERE ticket_hash = ?', ticketHash);
      if (found.expiresAt <= Date.now()) return null;
      return {
        who: JSON.parse(found.who) as Who,
        ...(found.until === null ? {} : { until: found.until }),
        ...(found.workspaceId === null ? {} : { workspaceId: found.workspaceId }),
      };
    }),
  };
}
