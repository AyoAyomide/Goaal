// A goal that moves from one workspace to another, with its chats, work and earlier versions: see models/goal-move.ts.
//
// It arrives as a deleted goal, so nobody sees half of it, and one that stops halfway goes away by itself like any other
// deleted goal. The last step makes it a normal goal, and only when everything that came before is still there.
import { randomInt } from 'node:crypto';
import RefusedError from '../../errors/refusedError.ts';
import type { SqlDatabase, SqlInput } from './database.ts';
import type { GoalLimits } from '../../config.ts';
import type { Room } from './size-tables.ts';

// `stamp`: the goal as it was where it came from. `arrived`: as it was here when it became a normal goal. Null: it is not one yet.
export const ARRIVAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS arrivals (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    run INTEGER NOT NULL,
    stamp TEXT NOT NULL,
    arrived TEXT,
    PRIMARY KEY (workspace_id, goal_id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
`;

// What goes along, each one after the tables that it refers to.
const TABLES = ['work', 'claims', 'messages', 'goal_chats', 'versions'] as const;
export type GoalTable = (typeof TABLES)[number];
export type GoalRow = Record<string, SqlInput>;
export interface GoalPlace { table: GoalTable; after: number }
export interface GoalRows { table: GoalTable; rows: GoalRow[]; next: GoalPlace | null }

// Cloudflare sends at most 32 MB from one database to another. The contents of a version can be in a file, which takes a
// question of its own.
const PAGE_BYTES = 4 * 1024 * 1024;
const PAGE_ROWS = { work: 500, claims: 500, messages: 500, goal_chats: 1, versions: 25 };

const stopped = (): RefusedError => new RefusedError(409, 'This goal changed while it was being moved. Try again.', 'changed');

export interface ArrivalTables {
  has(goalId: string): boolean;
  // Where it comes from. Null: it is not there.
  leaving(goalId: string): { stamp: string; data: string; images: string[] } | null;
  rows(goalId: string, from: GoalPlace | null): GoalRows;
  // Only in the step that removes it there. Throws when the goal changed since.
  checkUnchanged(goalId: string, stamp: string): void;

  // Where it goes to. there: an earlier try brought it, as it is now. old: the same, but it changed where it came from since,
  // and nobody changed it here. taken: another goal has this ID. Someone who does not own the workspace replaces nothing in it,
  // also not a goal that was deleted and can still come back.
  begin(goalId: string, stamp: string, isOwner: boolean): number | 'there' | 'taken' | { old: number };
  add(goalId: string, run: number, table: GoalTable, rows: GoalRow[]): void;
  // Only in the step that makes it a normal goal.
  finish(goalId: string, run: number): void;
  // Only in the step that takes it back. Throws when someone changed it already.
  takeBack(goalId: string, run: number): void;
  cancel(goalId: string, run: number): void;
}

// `current` throws when this shard does not hold the workspace, or when it is being moved.
export function createArrivalTables(database: SqlDatabase, workspaceId: string, current: () => { seq: number }, room: Room, limits: Pick<GoalLimits, 'historyBytes'>): ArrivalTables {
  // Which revision and which chats: any change to the goal, its work or its messages is another stamp.
  function stampOf(goalId: string): string | null {
    const [goal] = database.all<{ revision: number; saves: number }>(`SELECT revision, coalesce((SELECT saves FROM goal_chats WHERE goal_chats.workspace_id = goals.workspace_id AND goal_id = goals.id), 0) AS saves
      FROM goals WHERE workspace_id = ? AND id = ?`, workspaceId, goalId);
    return goal ? `${workspaceId}/${goal.revision}/${goal.saves}` : null;
  }
  const arrivalOf = (goalId: string) => database.all<{ run: number; stamp: string; arrived: string | null }>('SELECT run, stamp, arrived FROM arrivals WHERE workspace_id = ? AND goal_id = ?', workspaceId, goalId)[0];

  return {
    has(goalId) {
      current();
      return database.all('SELECT 1 FROM goals WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', workspaceId, goalId).length > 0;
    },
    leaving: goalId => database.transaction('read', () => {
      current();
      const [goal] = database.all<{ data: string }>('SELECT data FROM goals WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL', workspaceId, goalId);
      if (!goal) return null;
      const images = database.all<{ sha256: string }>(`SELECT sha256 FROM attachments WHERE workspace_id = ? AND goal_id = ?
        UNION SELECT value FROM versions, json_each(versions.images) WHERE workspace_id = ? AND goal_id = ?`, workspaceId, goalId, workspaceId, goalId).map(row => row.sha256);
      return { stamp: stampOf(goalId)!, data: goal.data, images };
    }),
    rows: (goalId, from) => database.transaction('read', () => {
      current();
      const { table, after } = from ?? { table: TABLES[0], after: 0 };
      const following = TABLES[TABLES.indexOf(table) + 1];
      const columns = database.all<{ name: string }>(`PRAGMA table_info(${table})`).map(({ name }) => name).filter(name => !['workspace_id', 'goal_id', 'number'].includes(name));
      const sizes = database.all<{ at: number; bytes: number }>(`SELECT rowid AS at, ${columns.map(name => `coalesce(octet_length(${name}), 0)`).join(' + ')} AS bytes
        FROM ${table} WHERE workspace_id = ? AND goal_id = ? AND rowid > ? ORDER BY rowid LIMIT ${PAGE_ROWS[table]}`, workspaceId, goalId, after);
      let [count, bytes] = [0, 0];
      while (count < sizes.length && (!count || bytes + sizes[count]!.bytes <= PAGE_BYTES)) bytes += sizes[count++]!.bytes;
      if (!count) return { table, rows: [], next: following ? { table: following, after: 0 } : null };
      const last = sizes[count - 1]!.at;
      return { table, rows: database.all<GoalRow>(`SELECT ${columns.join(', ')} FROM ${table} WHERE workspace_id = ? AND goal_id = ? AND rowid > ? AND rowid <= ? ORDER BY rowid`, workspaceId, goalId, after, last), next: { table, after: last } };
    }),
    checkUnchanged(goalId, stamp) {
      if (stampOf(goalId) !== stamp) throw stopped();
    },

    begin: (goalId, stamp, isOwner) => database.transaction('write', () => {
      const { seq } = current();
      const [goal] = database.all<{ seq: number; deleted: number }>('SELECT seq, deleted_at IS NOT NULL AS deleted FROM goals WHERE workspace_id = ? AND id = ?', workspaceId, goalId);
      const earlier = arrivalOf(goalId);
      if (goal && !goal.deleted) {
        if (!earlier?.arrived) return 'taken';
        if (earlier.stamp === stamp) {
          // The move that brought it may still be running. It must not take it back anymore, because this one relies on it.
          database.run('UPDATE arrivals SET run = ? WHERE workspace_id = ? AND goal_id = ?', randomInt(2 ** 47), workspaceId, goalId);
          return 'there';
        }
        const isSamePlace = earlier.stamp.split('/')[0] === stamp.split('/')[0];
        return isOwner && isSamePlace && earlier.arrived === stampOf(goalId) ? { old: earlier.run } : 'taken';
      }
      if (goal) {
        if (!isOwner && (!earlier || earlier.arrived)) return 'taken';
        // It was here before, or an earlier try stopped. A browser from before may not know that it was deleted.
        database.run('UPDATE shard_workspaces SET oldest_seq = MAX(oldest_seq, ?) WHERE workspace_id = ?', goal.seq, workspaceId);
        database.run('DELETE FROM goals WHERE workspace_id = ? AND id = ?', workspaceId, goalId);
      }
      const [now, run] = [Date.now(), randomInt(2 ** 47)];
      database.run("INSERT INTO goals (workspace_id, id, position, data, revision, seq, saved_at, deleted_at) VALUES (?, ?, 0, '{}', ?, ?, ?, ?)", workspaceId, goalId, seq, seq, now, now);
      database.run('INSERT INTO arrivals (workspace_id, goal_id, run, stamp) VALUES (?, ?, ?, ?)', workspaceId, goalId, run, stamp);
      return run;
    }),
    add: (goalId, run, table, rows) => database.transaction('write', () => {
      current();
      const arrival = arrivalOf(goalId);
      if (arrival?.run !== run || arrival.arrived) throw stopped();
      const before = room.used();
      for (const row of rows) {
        const columns = Object.keys(row);
        database.run(`INSERT INTO ${table} (workspace_id, goal_id, ${columns.join(', ')}) VALUES (?, ?, ${columns.map(() => '?').join(', ')})`, workspaceId, goalId, ...columns.map(name => row[name]!));
      }
      const { historyBytes } = limits;
      if (table === 'versions' && historyBytes !== Infinity) {
        // It gets the room that is left. The other goals keep all their versions.
        database.run(`DELETE FROM versions WHERE number IN (SELECT number FROM (
          SELECT number, goal_id, sum(coalesce(octet_length(goal), size, 0)) OVER (ORDER BY goal_id = ?, saved_at DESC, number DESC) AS total
          FROM versions LEFT JOIN history_files USING (workspace_id, file) WHERE workspace_id = ?) WHERE total > ? AND goal_id = ?)`, goalId, workspaceId, historyBytes, goalId);
      }
      room.settle(room.used() - before, true, goalId);
      if (!arrivalOf(goalId)) throw stopped();
    }),
    finish(goalId, run) {
      if (arrivalOf(goalId)?.run !== run) throw stopped();
      database.run('UPDATE arrivals SET arrived = ? WHERE workspace_id = ? AND goal_id = ?', stampOf(goalId)!, workspaceId, goalId);
    },
    takeBack(goalId, run) {
      const arrival = arrivalOf(goalId);
      if (arrival?.run !== run || arrival.arrived !== stampOf(goalId)) throw stopped();
      // From now on it is as if it never arrived.
      database.run('UPDATE arrivals SET arrived = NULL WHERE workspace_id = ? AND goal_id = ?', workspaceId, goalId);
    },
    cancel: (goalId, run) => database.transaction('write', () => {
      const arrival = arrivalOf(goalId);
      if (arrival?.run === run && !arrival.arrived) database.run('DELETE FROM goals WHERE workspace_id = ? AND id = ? AND deleted_at IS NOT NULL', workspaceId, goalId);
    }),
  };
}
