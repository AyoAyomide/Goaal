// How much a workspace stores in its shard: goals, also deleted ones, their history, and chats and work. The
// database counts it itself, in shard_workspaces.data_bytes, so nothing can be saved without being counted.
//
// Versions that are in files already are not counted here, apart from their row. They have a limit of their own.
//
// A full workspace first loses old history that is not in files yet, and then the goals that were deleted first. Only when that is
// not enough, something new is refused.
import { RESERVE } from '../../config.ts';
import type { GoalLimits } from '../../config.ts';
import RefusedError from '../../errors/refusedError.ts';
import type { SqlDatabase } from './database.ts';

const MB = 1024 * 1024;

// What a row takes: its texts, and about what SQLite needs for the IDs and indexes around them (measured).
// Tasks are not here: they are counted as part of their goal, and have a limit of their own.
const ROWS: Record<string, { fixed: number; texts: string[] }> = {
  goals: { fixed: 300, texts: ['data'] },
  versions: { fixed: 300, texts: ['title', 'images', 'goal'] },
  work: { fixed: 500, texts: ['title', 'request', 'context', 'checkpoint', 'agents'] },
  messages: { fixed: 600, texts: ['body'] },
  goal_chats: { fixed: 300, texts: ['team', 'shared'] },
  // Their contents are elsewhere, and have a limit of their own.
  files: { fixed: 250, texts: [] },
  history_files: { fixed: 250, texts: [] },
};
const sizeOf = (table: string, row = table): string => [ROWS[table]!.fixed, ...ROWS[table]!.texts.map(name => `coalesce(octet_length(${row}.${name}), 0)`)].join(' + ');

export const SIZE_TRIGGERS = Object.entries(ROWS).map(([table, { texts }]) => {
  const count = (name: string, event: string, row: 'new' | 'old', change: string): string => `
  CREATE TRIGGER ${table}_${name} AFTER ${event} ON ${table} BEGIN
    UPDATE shard_workspaces SET data_bytes = data_bytes ${change} WHERE workspace_id = ${row}.workspace_id;
  END;`;
  return count('size_added', 'INSERT', 'new', `+ (${sizeOf(table, 'new')})`)
    + count('size_removed', 'DELETE', 'old', `- (${sizeOf(table, 'old')})`)
    + (texts.length ? count('size_changed', `UPDATE OF ${texts.join(', ')}`, 'new', `+ (${sizeOf(table, 'new')}) - (${sizeOf(table, 'old')})`) : '');
}).join('\n');

// Which versions to remove when there are `tooMuch` bytes. The goal with the most history loses its oldest version first, so
// one that changes a lot does not cost the others theirs. `versions`: the oldest first.
export function versionsToRemove(versions: { number: number; goalId: string; bytes: number }[], tooMuch: number): number[] {
  const goals = new Map<string, { bytes: number; versions: typeof versions }>();
  for (const version of versions) {
    const goal = goals.get(version.goalId) ?? { bytes: 0, versions: [] };
    goal.bytes += version.bytes;
    goal.versions.push(version);
    goals.set(version.goalId, goal);
  }
  const removed: number[] = [];
  while (tooMuch > 0) {
    let largest: { bytes: number; versions: typeof versions } | undefined;
    for (const goal of goals.values()) if (goal.versions.length && (!largest || goal.bytes > largest.bytes)) largest = goal;
    if (!largest) break;
    const { number, bytes } = largest.versions.shift()!;
    largest.bytes -= bytes;
    tooMuch -= bytes;
    removed.push(number);
  }
  return removed;
}

// Everything here is only for inside a transaction.
export interface Room {
  used(): number;
  // Of one goal, with its history, chats and work.
  goal(goalId: string): number;
  // After a change: removes what is old when there is too much, and refuses the change when that is not enough. The
  // refusal undoes it all. `growth`: how much more there is to keep. `adds`: it is something new, and not an edit. `arriving`:
  // the goal that is moved here, which loses its own history before others lose theirs.
  settle(growth: number, adds: boolean, arriving?: string): void;
}

// `forget` removes a deleted goal with all it has.
export function createRoom(database: SqlDatabase, workspaceId: string, limits: Pick<GoalLimits, 'dataBytes'>, forget: (goal: { id: string; seq: number }) => void): Room {
  const used = (): number => database.all<{ bytes: number }>('SELECT data_bytes AS bytes FROM shard_workspaces WHERE workspace_id = ?', workspaceId)[0]?.bytes ?? 0;

  // The oldest are those that were made first, also when they were moved here later. When the goal itself was saved says
  // nothing: this save may have replaced one that nobody touched for a year.
  function removeOld(arriving: string): void {
    const maxBytes = limits.dataBytes;
    let tooMuch = used() - maxBytes;
    if (tooMuch <= 0) return;
    const versions = database.all<{ number: number; goalId: string; bytes: number }>(`SELECT number, goal_id AS goalId, ${sizeOf('versions')} AS bytes FROM versions WHERE workspace_id = ? AND goal IS NOT NULL ORDER BY saved_at, number`, workspaceId);
    for (const group of [versions.filter(({ goalId }) => goalId === arriving), versions.filter(({ goalId }) => goalId !== arriving)]) {
      const removed = versionsToRemove(group, tooMuch);
      if (!removed.length) continue;
      database.run('DELETE FROM versions WHERE number IN (SELECT value FROM json_each(?))', JSON.stringify(removed));
      tooMuch = used() - maxBytes;
    }
    if (tooMuch <= 0) return;
    // The arriving goal counts as deleted until all of it is here.
    for (const goal of database.all<{ id: string; seq: number }>('SELECT id, seq FROM goals WHERE workspace_id = ? AND deleted_at IS NOT NULL AND id <> ? ORDER BY seq, id', workspaceId, arriving)) {
      forget(goal);
      if (used() <= maxBytes) return;
    }
  }

  return {
    used,
    goal: goalId => ['goals', 'versions', 'work', 'messages', 'goal_chats'].reduce((sum, table) =>
      sum + database.all<{ bytes: number }>(`SELECT coalesce(sum(${sizeOf(table)}), 0) AS bytes FROM ${table} WHERE workspace_id = ? AND ${table === 'goals' ? 'id' : 'goal_id'} = ?`, workspaceId, goalId)[0]!.bytes, 0),
    settle(growth, adds, arriving = '') {
      const maxBytes = limits.dataBytes;
      if (maxBytes === Infinity) return;
      removeOld(arriving);
      if (growth > 0 && used() > maxBytes * (adds ? 1 : 1 + RESERVE)) {
        throw new RefusedError(413, `Your goals and chats fill the ${maxBytes / MB} MB you can store here. Delete goals or tasks you no longer need to make room.`);
      }
    },
  };
}
