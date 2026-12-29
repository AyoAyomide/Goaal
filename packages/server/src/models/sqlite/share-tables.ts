// The shared goals of the workspaces in a shard: models/shares.ts. `entry` has the key of a share, so it never leaves
// the server except as an invite to someone of that workspace.
//
// `base`, the goal as it was last sent or received, is apart because a row can be 2 MB. These rows do not count in
// size-tables.ts: together they are at most as big as the goals, and a goal must not get too big by sharing it.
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
`;

export interface ShareTables {
  any(): boolean;
  read(): ShareState;
  // Writes only what differs from `before`.
  write(before: ShareState, state: ShareState): void;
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
    for (const id of old.keys()) database.run('DELETE FROM shares WHERE workspace_id = ? AND share_id = ?', workspaceId, id);
    const [notices, past] = [JSON.stringify(state.notices), JSON.stringify(state.past)];
    if (notices !== JSON.stringify(before.notices) || past !== JSON.stringify(before.past)) {
      database.run('INSERT INTO share_notes (workspace_id, notices, past) VALUES (?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET notices = excluded.notices, past = excluded.past', workspaceId, notices, past);
    }
  }),
});
