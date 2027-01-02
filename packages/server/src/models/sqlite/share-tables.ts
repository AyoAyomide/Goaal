// The shared goals of the workspaces in a shard: models/shares.ts. `entry` has the key of a share, so it never leaves
// the server except as an invite to someone of that workspace.
//
// `base`, the goal as it was last sent or received, is apart because a row can be 2 MB. These rows do not count in
// size-tables.ts: together they are at most as big as the goals, and a goal must not get too big by sharing it.
//
// `share_codes`: the relay sends such a code when a shared goal changed. It is random and names only the shard, so the relay
// does not learn whose goal it is. `member_news` counts what the relay said about the members.
import { createHash, randomBytes } from 'node:crypto';
import type { ShareEntry, ShareState } from '../shares.ts';
import type { SqlDatabase } from './database.ts';

// Newer than the other tables, so a database from before gets them when it is opened.
export const SHARE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS shares (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    share_id TEXT NOT NULL,
    entry TEXT NOT NULL,
    base TEXT,
    PRIMARY KEY (workspace_id, share_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS share_notes (
    workspace_id TEXT PRIMARY KEY REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    notices TEXT NOT NULL,
    past TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS share_codes (
    code TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    share_id TEXT NOT NULL,
    member_news INTEGER NOT NULL DEFAULT 0,
    UNIQUE (workspace_id, share_id)
  ) STRICT;
`;

export interface ShareTables {
  any(): boolean;
  read(): ShareState;
  // Writes only what differs from `before`.
  write(before: ShareState, state: ShareState): void;
  // The code of a share in this shard. After a move to another shard it gets a new one.
  code(shareId: string, shardId: string): string;
  // Differs when something changed that the web app shows about shared goals. Not after every sync.
  stamp(): string;
}

// Whose shares have these codes. `members`: counts them as news about the members.
export function findShareCodes(database: SqlDatabase, codes: string[], members: boolean): { workspaceId: string; shareId: string }[] {
  if (!codes.length) return [];
  const json = JSON.stringify(codes);
  const found = database.all<{ workspaceId: string; shareId: string }>(
    'SELECT workspace_id AS workspaceId, share_id AS shareId FROM share_codes WHERE code IN (SELECT value FROM json_each(?))',
    json,
  );
  if (found.length && members) {
    database.run('UPDATE share_codes SET member_news = member_news + 1 WHERE code IN (SELECT value FROM json_each(?))', json);
  }
  return found;
}

// Whose share has this code. `members`: counts it as news about the members.
export function findShareCode(database: SqlDatabase, code: string, members: boolean): { workspaceId: string; shareId: string } | null {
  return findShareCodes(database, [code], members)[0] ?? null;
}

const rowOf = ({ base, ...entry }: ShareEntry): { entry: string; base: string | null } => ({ entry: JSON.stringify(entry), base: base ? JSON.stringify(base) : null });

// `check` throws when this shard does not hold the workspace, or when it is being moved.
export const createShareTables = (database: SqlDatabase, workspaceId: string, check: () => void): ShareTables => ({
  any: () => database.all('SELECT 1 FROM shares WHERE workspace_id = ? LIMIT 1', workspaceId).length > 0,
  read: () => database.transaction('read', () => {
    check();
    const [notes] = database.all<{ notices: string; past: string }>('SELECT notices, past FROM share_notes WHERE workspace_id = ?', workspaceId);
    return {
      shares: database.all<{ entry: string; base: string | null }>('SELECT entry, base FROM shares WHERE workspace_id = ? ORDER BY share_id', workspaceId)
        .map(({ entry, base }) => ({ ...JSON.parse(entry) as ShareEntry, ...(base ? { base: JSON.parse(base) } : {}) })),
      notices: JSON.parse(notes?.notices ?? '[]') as ShareState['notices'],
      past: JSON.parse(notes?.past ?? '[]') as ShareState['past'],
    };
  }),
  write: (before, state) => database.transaction('write', () => {
    check();
    const old = new Map(before.shares.map(share => [share.shareId, rowOf(share)]));
    for (const share of state.shares) {
      const [row, saved] = [rowOf(share), old.get(share.shareId)];
      old.delete(share.shareId);
      if (row.entry === saved?.entry && row.base === saved.base) continue;
      database.run('INSERT INTO shares (workspace_id, share_id, entry, base) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, share_id) DO UPDATE SET entry = excluded.entry, base = excluded.base', workspaceId, share.shareId, row.entry, row.base);
    }
    for (const id of old.keys()) for (const table of ['shares', 'share_codes']) database.run(`DELETE FROM ${table} WHERE workspace_id = ? AND share_id = ?`, workspaceId, id);
    const [notices, past] = [JSON.stringify(state.notices), JSON.stringify(state.past)];
    if (notices !== JSON.stringify(before.notices) || past !== JSON.stringify(before.past)) {
      database.run('INSERT INTO share_notes (workspace_id, notices, past) VALUES (?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET notices = excluded.notices, past = excluded.past', workspaceId, notices, past);
    }
  }),
  code: (shareId, shardId) => database.transaction('write', () => {
    check();
    const [saved] = database.all<{ code: string }>('SELECT code FROM share_codes WHERE workspace_id = ? AND share_id = ?', workspaceId, shareId);
    if (saved?.code.startsWith(`${shardId}.`)) return saved.code;
    const code = `${shardId}.${randomBytes(32).toString('base64url')}`;
    database.run('INSERT INTO share_codes (code, workspace_id, share_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, share_id) DO UPDATE SET code = excluded.code', code, workspaceId, shareId);
    return code;
  }),
  stamp() {
    const shown = database.all<{ entry: string }>('SELECT entry FROM shares WHERE workspace_id = ? ORDER BY share_id', workspaceId)
      .map(({ entry }) => ({ ...JSON.parse(entry) as ShareEntry, version: 0, lastSyncAt: '', chatsSent: '', memberToken: '' }));
    const notes = database.all('SELECT notices FROM share_notes WHERE workspace_id = ?', workspaceId);
    const news = database.all('SELECT share_id, member_news FROM share_codes WHERE workspace_id = ? AND member_news > 0 ORDER BY share_id', workspaceId);
    return shown.length || notes.length ? createHash('sha256').update(JSON.stringify([shown, notes, news])).digest('base64url').slice(0, 22) : '';
  },
});
