// The apps that someone connected, such as ChatGPT or Claude, in the control database. Each has access of its own to
// one workspace: a token that works for a short time, and one to renew it. Only hashes of them are stored.
import type { Settings } from '../../config.ts';
import { hashToken } from '../../helpers/@accessToken.ts';
import { agentOf } from '../../shared/known-agents.ts';
import type { SqlDatabase } from './database.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Someone who allowed an app is on their way back to it.
const CODE_TIME = 5 * MINUTE;
// An app that did not get the answer may ask again with the same token. After that, someone else has it.
const RETRY_TIME = 2 * MINUTE;
// How long a token that was used is remembered, to notice that.
const USED_TIME = 7 * DAY;

// These are no part of the schema version: an older Goaal ignores them.
const APP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    client_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS apps_user ON apps (user_id);
  CREATE INDEX IF NOT EXISTS apps_workspace ON apps (workspace_id);

  CREATE TABLE IF NOT EXISTS app_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    client_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS app_codes_user ON app_codes (user_id);
  CREATE INDEX IF NOT EXISTS app_codes_workspace ON app_codes (workspace_id);

  CREATE TABLE IF NOT EXISTS app_tokens (
    token_hash TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'renew')),
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS app_tokens_app ON app_tokens (app_id);
`;

// An app that asks for access. `clientHash`: of the ID it gave itself. `host`: where people go back to, or '' for an
// app on their own computer.
export interface AskingApp { clientHash: string; name: string; host: string }
// `workspace`: the only one that it can use.
// `connection`: see appConnection.
export interface ConnectedApp { id: string; connection: string; name: string; host: string; workspace: string; since: number; usedAt: number }
// What the access of an app belongs to (connection-tables.ts). An app gets a new ID each time it connects, and what the
// person lets it do must still count then. So this is about the name and host that the person sees.
export const APP_CONNECTION = 'app_';
export const appConnection = ({ name, host }: Pick<AskingApp, 'name' | 'host'>): string => {
  const normHost = host.trim().toLowerCase();
  const normName = agentOf({ name, host: normHost }).provider || name.trim().toLowerCase();
  return APP_CONNECTION + hashToken(JSON.stringify([normHost, normName]));
};
// The hashes of a new pair.
export interface TokenPair { access: string; renew: string }

export interface AppTables {
  // Whose app has this token, and for which workspace.
  holderOfApp(tokenHash: string, now: number): { id: string; userId: string; workspaceId: string; name: string; host: string } | undefined;
  apps(userId: string): ConnectedApp[];
  // full: this person has too many apps.
  addCode(userId: string, workspaceId: string, codeHash: string, app: AskingApp): 'full' | null;
  // Connects the app. A code works once. False: it does not work, or not anymore.
  useCode(codeHash: string, pair: TokenPair): boolean;
  // A new pair. A token that was used before by someone else ends the access of the app.
  renewApp(renewHash: string, clientHash: string, pair: TokenPair): boolean;
  // Without an ID: all of them.
  endApps(userId: string, id?: string): void;
  // The apps go along when a guest's workspace gets another owner.
  giveApps(fromUserId: string, toUserId: string): void;
}

export function createAppTables(database: SqlDatabase, { apps: limits }: Pick<Settings, 'apps'>): AppTables {
  database.exec(APP_SCHEMA);

  function addPair(appId: string, { access, renew }: TokenPair, now: number): void {
    database.run('DELETE FROM app_tokens WHERE app_id = ? AND expires_at <= ?', appId, now);
    database.run("INSERT INTO app_tokens (token_hash, app_id, kind, expires_at) VALUES (?, ?, 'access', ?)", access, appId, now + limits.accessTime);
    database.run("INSERT INTO app_tokens (token_hash, app_id, kind, expires_at) VALUES (?, ?, 'renew', ?)", renew, appId, now + limits.days * DAY);
  }

  // Without a token that still works, an app can never come back.
  const removeOld = (userId: string, now: number): void => {
    database.run('DELETE FROM apps WHERE user_id = ? AND id NOT IN (SELECT app_id FROM app_tokens WHERE expires_at > ? AND used_at IS NULL)', userId, now);
    database.run('DELETE FROM app_codes WHERE expires_at <= ?', now);
  };

  return {
    holderOfApp(tokenHash, now) {
      const [found] = database.all<{ id: string; userId: string; workspaceId: string; name: string; host: string; usedAt: number }>(`
        SELECT apps.id, user_id AS userId, workspace_id AS workspaceId, name, host, apps.used_at AS usedAt FROM app_tokens JOIN apps ON apps.id = app_id
        WHERE token_hash = ? AND kind = 'access' AND expires_at > ?`, tokenHash, now);
      // Not at each request: every write costs time and money.
      if (found && found.usedAt < now - HOUR) database.run('UPDATE apps SET used_at = ? WHERE id = ?', now, found.id);
      return found;
    },
    apps: userId => database.transaction('write', () => {
      removeOld(userId, Date.now());
      return database.all<Omit<ConnectedApp, 'connection'>>('SELECT id, name, host, workspace_id AS workspace, created_at AS since, used_at AS usedAt FROM apps WHERE user_id = ? ORDER BY created_at DESC, id', userId).map(app => ({ ...app, connection: appConnection(app) }));
    }),
    addCode: (userId, workspaceId, codeHash, { clientHash, name, host }) => database.transaction('write', () => {
      const now = Date.now();
      removeOld(userId, now);
      const [{ appCount }] = database.all<{ appCount: number }>('SELECT count(*) AS appCount FROM apps WHERE user_id = ?', userId);
      const [{ codeCount }] = database.all<{ codeCount: number }>('SELECT count(*) AS codeCount FROM app_codes WHERE user_id = ? AND expires_at > ?', userId, now);
      if (appCount + codeCount >= limits.max) return 'full';
      database.run('INSERT INTO app_codes (code_hash, user_id, workspace_id, client_hash, name, host, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', codeHash, userId, workspaceId, clientHash, name, host, now + CODE_TIME);
      return null;
    }),
    useCode: (codeHash, pair) => database.transaction('write', () => {
      const now = Date.now();
      const [code] = database.all<AskingApp & { userId: string; workspaceId: string }>(`SELECT user_id AS userId, workspace_id AS workspaceId, client_hash AS clientHash, name, host
        FROM app_codes WHERE code_hash = ? AND expires_at > ?`, codeHash, now);
      if (!code) return false;
      database.run('DELETE FROM app_codes WHERE code_hash = ?', codeHash);
      removeOld(code.userId, now);
      const [{ count }] = database.all<{ count: number }>('SELECT count(*) AS count FROM apps WHERE user_id = ?', code.userId);
      if (count >= limits.max) return false;
      const id = `a${crypto.randomUUID().replaceAll('-', '')}`;
      database.run('INSERT INTO apps (id, user_id, workspace_id, client_hash, name, host, created_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, code.userId, code.workspaceId, code.clientHash, code.name, code.host, now, now);
      addPair(id, pair, now);
      return true;
    }),
    renewApp: (renewHash, clientHash, pair) => database.transaction('write', () => {
      const now = Date.now();
      const [found] = database.all<{ id: string; clientHash: string; usedAt: number | null }>(`
        SELECT apps.id, client_hash AS clientHash, app_tokens.used_at AS usedAt FROM app_tokens JOIN apps ON apps.id = app_id JOIN users ON users.id = user_id
        WHERE token_hash = ? AND kind = 'renew' AND app_tokens.expires_at > ? AND users.status = 'active' AND (users.expires_at IS NULL OR users.expires_at > ?)`, renewHash, now, now);
      if (!found || found.clientHash !== clientHash) return false;
      if (found.usedAt !== null && found.usedAt < now - RETRY_TIME) {
        database.run('DELETE FROM apps WHERE id = ?', found.id);
        return false;
      }
      if (found.usedAt === null) database.run('UPDATE app_tokens SET used_at = ?, expires_at = ? WHERE token_hash = ?', now, now + USED_TIME, renewHash);
      // Revoke prior access tokens when issuing a new pair so rotating tokens cannot multiply concurrent sessions.
      database.run("DELETE FROM app_tokens WHERE app_id = ? AND kind = 'access'", found.id);
      addPair(found.id, pair, now);
      // Bound active and used renew tokens per app so retries within RETRY_TIME cannot accumulate unbounded rows.
      database.run(
        `DELETE FROM app_tokens WHERE app_id = ? AND kind = 'renew' AND used_at IS NULL AND token_hash NOT IN (
          SELECT token_hash FROM app_tokens WHERE app_id = ? AND kind = 'renew' AND used_at IS NULL ORDER BY expires_at DESC, rowid DESC LIMIT 2
        )`,
        found.id, found.id,
      );
      database.run(
        `DELETE FROM app_tokens WHERE app_id = ? AND kind = 'renew' AND used_at IS NOT NULL AND token_hash NOT IN (
          SELECT token_hash FROM app_tokens WHERE app_id = ? AND kind = 'renew' AND used_at IS NOT NULL ORDER BY used_at DESC, rowid DESC LIMIT 10
        )`,
        found.id, found.id,
      );
      return true;
    }),
    endApps(userId, id) {
      if (id === undefined) database.run('DELETE FROM apps WHERE user_id = ?', userId);
      else database.run('DELETE FROM apps WHERE user_id = ? AND id = ?', userId, id);
      // One that was just allowed must not connect after this.
      database.run('DELETE FROM app_codes WHERE user_id = ?', userId);
    },
    giveApps(from, to) {
      const now = Date.now();
      removeOld(to, now);
      removeOld(from, now);
      database.run('DELETE FROM app_codes WHERE user_id = ?', from);
      const [{ count }] = database.all<{ count: number }>('SELECT count(*) AS count FROM apps WHERE user_id = ?', to);
      const room = Math.max(0, limits.max - count);
      if (room > 0) {
        const keep = database.all<{ id: string }>(
          'SELECT id FROM apps WHERE user_id = ? ORDER BY used_at DESC, created_at DESC, id LIMIT ?',
          from, room,
        );
        for (const { id } of keep) {
          database.run('UPDATE apps SET user_id = ? WHERE id = ?', to, id);
        }
      }
      database.run('DELETE FROM apps WHERE user_id = ?', from);
    },
  };
}
