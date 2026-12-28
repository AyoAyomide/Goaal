// Earlier versions of goals, one row each. The goal itself is compressed JSON.
// No link to the goals table: a deleted goal keeps its history, in case it comes back.
import type { SqlDatabase } from './database.ts';
import type { GoalVersion } from '../../shared/types.ts';

export const VERSION_SCHEMA = `
  CREATE TABLE versions (
    number INTEGER PRIMARY KEY,
    goal_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    tasks INTEGER NOT NULL,
    images TEXT NOT NULL,
    goal BLOB NOT NULL,
    UNIQUE (goal_id, id)
  ) STRICT;
`;

export interface NewVersion extends GoalVersion { goalId: string; images: string[]; goal: Uint8Array }

export interface VersionTables {
  // Newest first.
  list(goalId: string): GoalVersion[];
  read(goalId: string, id: string): Uint8Array | null;
  // The images that any version of any goal shows.
  images(): Set<string>;
  // Adds a version and removes the oldest ones over `kept`. One that is there already is left alone.
  add(version: NewVersion, kept: number): void;
  removeGoal(goalId: string): void;
}

export function createVersionTables(database: SqlDatabase): VersionTables {
  return {
    list: goalId => database.all<GoalVersion>('SELECT id, title, saved_at AS savedAt, tasks FROM versions WHERE goal_id = ? ORDER BY saved_at DESC, number DESC', goalId).map(row => ({ ...row })),
    read: (goalId, id) => database.all<{ goal: Uint8Array }>('SELECT goal FROM versions WHERE goal_id = ? AND id = ?', goalId, id)[0]?.goal ?? null,
    images: () => new Set(database.all<{ images: string }>("SELECT images FROM versions WHERE images <> '[]'").flatMap(row => JSON.parse(row.images) as string[])),
    add({ goalId, id, title, savedAt, tasks, images, goal }, kept) {
      database.run('INSERT OR IGNORE INTO versions (goal_id, id, title, saved_at, tasks, images, goal) VALUES (?, ?, ?, ?, ?, ?, ?)', goalId, id, title, savedAt, tasks, JSON.stringify(images), goal);
      database.run('DELETE FROM versions WHERE goal_id = ? AND number NOT IN (SELECT number FROM versions WHERE goal_id = ? ORDER BY saved_at DESC, number DESC LIMIT ?)', goalId, goalId, kept);
    },
    removeGoal: goalId => database.run('DELETE FROM versions WHERE goal_id = ?', goalId),
  };
}
