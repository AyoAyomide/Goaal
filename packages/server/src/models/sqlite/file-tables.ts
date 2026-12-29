// Which files a workspace has stored (files), and which tasks show them (attachments). The contents are
// outside the database: see models/workspace-files.ts. Text files are not here: a goal holds their text.
//
// A file is `ready` once its contents are stored, and not anymore when their removal begins. So a row that is
// not ready is a store or a removal that stopped halfway, and the next cleaning finishes it.
import type { SqlDatabase, SqlValue } from './database.ts';
import { isStoredImage } from '../../shared/attachments.ts';
import type { GoalNode } from '../../shared/types.ts';
import { attachmentLists } from '../stored-images.ts';
import type { Room } from './size-tables.ts';

export interface FileTables {
  // Before the contents are stored. True: they are there already. Null: all files together would be more than `maxBytes`.
  begin(sha256: string, size: number, maxBytes: number, now: number): boolean | null;
  setReady(sha256: string): void;
  isReady(sha256: string): boolean;
  // The files that no goal and no earlier version uses, and that were not used since `before`. It also notes
  // which files are not used from now on. A deleted goal uses its files as long as it is kept.
  unused(now: number, before: number): string[];
  // Before the contents are removed. False: the file is used again, or was just stored again.
  beginRemoval(sha256: string, before: number): boolean;
  remove(sha256: string): void;
  // Only inside the transaction that saves the goal. `before`: the goal as it was, unless it is new or was deleted.
  saveGoal(goalId: string, before: GoalNode | null, tree: GoalNode): void;
}

type Row = Record<'task_id' | 'id' | 'sha256' | 'size' | 'details', SqlValue>;

function rowsOf(tree: GoalNode | null): Map<string, Row> {
  return new Map(attachmentLists(...(tree ? [tree] : [])).flatMap(node => node.attachments.filter(isStoredImage).map(({ sha256, ...details }) =>
    [`${node.id}/${details.id}`, { task_id: node.id, id: details.id, sha256, size: details.size, details: JSON.stringify(details) }] as const)));
}

// Takes the workspace twice. Not `files.workspace_id`: SQLite would then read every version again for each file.
const IS_USED = `(sha256 IN (SELECT sha256 FROM attachments WHERE workspace_id = ?)
  OR sha256 IN (SELECT value FROM versions, json_each(versions.images) WHERE workspace_id = ?))`;

// `check` refuses a workspace that is being moved or deleted.
export function createFileTables(database: SqlDatabase, workspaceId: string, check: () => void, room: Room): FileTables {
  const change = <T>(action: () => T): T => database.transaction('write', () => { check(); return action(); });
  return {
    begin: (sha256, size, maxBytes, now) => change(() => {
      const [{ others }] = database.all<{ others: number }>('SELECT coalesce(sum(size), 0) AS others FROM files WHERE workspace_id = ? AND sha256 <> ?', workspaceId, sha256);
      const [saved] = database.all<{ ready: number }>('SELECT ready FROM files WHERE workspace_id = ? AND sha256 = ?', workspaceId, sha256);
      if (!saved?.ready && others + size > maxBytes) return null;
      const bytesBefore = room.used();
      // A file that is stored again gets its full time again, before a goal must use it.
      database.run(`INSERT INTO files (workspace_id, sha256, size, unused_since) VALUES (?, ?, ?, ?)
        ON CONFLICT (workspace_id, sha256) DO UPDATE SET unused_since = excluded.unused_since`, workspaceId, sha256, size, now);
      room.settle(room.used() - bytesBefore, true);
      return Boolean(saved?.ready);
    }),
    setReady: sha256 => change(() => database.run('UPDATE files SET ready = 1 WHERE workspace_id = ? AND sha256 = ?', workspaceId, sha256)),
    isReady(sha256) {
      check();
      return database.all('SELECT 1 FROM files WHERE workspace_id = ? AND sha256 = ? AND ready = 1', workspaceId, sha256).length > 0;
    },
    unused: (now, before) => change(() => {
      database.run(`UPDATE files SET unused_since = NULL WHERE workspace_id = ? AND unused_since IS NOT NULL AND ${IS_USED}`, workspaceId, workspaceId, workspaceId);
      database.run(`UPDATE files SET unused_since = ? WHERE workspace_id = ? AND unused_since IS NULL AND NOT ${IS_USED}`, now, workspaceId, workspaceId, workspaceId);
      return database.all<{ sha256: string }>('SELECT sha256 FROM files WHERE workspace_id = ? AND unused_since <= ?', workspaceId, before).map(row => row.sha256);
    }),
    beginRemoval: (sha256, before) => change(() => {
      const [file] = database.all(`SELECT 1 FROM files WHERE workspace_id = ? AND sha256 = ? AND unused_since <= ? AND NOT ${IS_USED}`, workspaceId, sha256, before, workspaceId, workspaceId);
      if (file) database.run('UPDATE files SET ready = 0 WHERE workspace_id = ? AND sha256 = ?', workspaceId, sha256);
      return Boolean(file);
    }),
    remove: sha256 => change(() => database.run('DELETE FROM files WHERE workspace_id = ? AND sha256 = ?', workspaceId, sha256)),
    saveGoal(goalId, before, tree) {
      const old = rowsOf(before);
      // What a deleted goal had, now that it is back.
      if (!before) database.run('DELETE FROM attachments WHERE workspace_id = ? AND goal_id = ?', workspaceId, goalId);
      for (const [key, row] of rowsOf(tree)) {
        const saved = old.get(key);
        old.delete(key);
        if (saved?.sha256 === row.sha256 && saved.details === row.details) continue;
        database.run('INSERT OR REPLACE INTO attachments (workspace_id, goal_id, task_id, id, sha256, size, details) VALUES (?, ?, ?, ?, ?, ?, ?)',
          workspaceId, goalId, row.task_id, row.id, row.sha256, row.size, row.details);
        database.run('UPDATE files SET unused_since = NULL WHERE workspace_id = ? AND sha256 = ?', workspaceId, row.sha256);
      }
      for (const { task_id: taskId, id } of old.values()) database.run('DELETE FROM attachments WHERE workspace_id = ? AND goal_id = ? AND task_id = ? AND id = ?', workspaceId, goalId, taskId, id);
    },
  };
}
