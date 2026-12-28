// Earlier versions of goals (versions), and the files that hold most of them (history_files). See models/history.ts.
//
// A save puts the version here, in the same step as the goal. Later its contents go to a file, and `goal` becomes
// NULL. The name of that file is chosen at once, so a second try writes the same file again.
//
// history_files has a row before the file is written, and until it is removed. So a file that nothing uses is always
// found again, also when the server stopped halfway. `unused_since` is when its version was removed.
import type { SqlDatabase } from './database.ts';

export const HISTORY_SCHEMA = `
  CREATE TABLE versions (
    number INTEGER PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    tasks INTEGER NOT NULL,
    images TEXT NOT NULL,
    file TEXT NOT NULL DEFAULT (lower(hex(randomblob(32)))),
    goal BLOB,
    UNIQUE (workspace_id, goal_id, id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX versions_waiting ON versions (workspace_id) WHERE goal IS NOT NULL;

  CREATE TABLE history_files (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    size INTEGER NOT NULL,
    unused_since INTEGER,
    PRIMARY KEY (workspace_id, file)
  ) STRICT;
  CREATE INDEX history_files_unused ON history_files (unused_since) WHERE unused_since IS NOT NULL;
  CREATE TRIGGER versions_removed AFTER DELETE ON versions BEGIN
    UPDATE history_files SET unused_since = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE workspace_id = old.workspace_id AND file = old.file;
  END;
`;

export interface WaitingVersion { workspaceId: string; number: number; file: string }
export interface HistoryFile { workspaceId: string; file: string }

// For all workspaces of a shard. One that is being moved or deleted is left alone.
export interface HistoryTables {
  // Versions that are not in a file yet, in any order: so those that fail each time do not keep the others waiting.
  waiting(count: number): WaitingVersion[];
  // Before the file is written: what goes in it. Null: the version is gone, or was written already.
  begin(version: WaitingVersion): Uint8Array | null;
  // Once it is written. Does nothing for a version that was removed in the meantime.
  finish(version: WaitingVersion): void;
  // Files of versions that were removed before this time.
  unused(before: number, count: number): HistoryFile[];
  // Once the file is gone.
  remove(file: HistoryFile): void;
}

const ACTIVE = "workspace_id IN (SELECT workspace_id FROM shard_workspaces WHERE status = 'active')";

export const createHistoryTables = (database: SqlDatabase): HistoryTables => ({
  waiting: count => database.all(`SELECT workspace_id AS workspaceId, number, file FROM versions WHERE goal IS NOT NULL AND ${ACTIVE} ORDER BY random() LIMIT ?`, count),
  begin: ({ workspaceId, number, file }) => database.transaction('write', () => {
    const [version] = database.all<{ goal: Uint8Array }>(`SELECT goal FROM versions WHERE number = ? AND workspace_id = ? AND file = ? AND goal IS NOT NULL AND ${ACTIVE}`, number, workspaceId, file);
    if (!version) return null;
    database.run('INSERT OR IGNORE INTO history_files (workspace_id, file, size) VALUES (?, ?, ?)', workspaceId, file, version.goal.byteLength);
    return version.goal;
  }),
  finish: ({ workspaceId, number, file }) => database.run(`UPDATE versions SET goal = NULL WHERE number = ? AND workspace_id = ? AND file = ? AND ${ACTIVE}
    AND EXISTS (SELECT 1 FROM history_files WHERE history_files.workspace_id = versions.workspace_id AND history_files.file = versions.file)`, number, workspaceId, file),
  unused: (before, count) => database.all(`SELECT workspace_id AS workspaceId, file FROM history_files WHERE unused_since <= ? AND ${ACTIVE} ORDER BY random() LIMIT ?`, before, count),
  remove: ({ workspaceId, file }) => database.run(`DELETE FROM history_files WHERE workspace_id = ? AND file = ? AND unused_since IS NOT NULL AND ${ACTIVE}`, workspaceId, file),
});
