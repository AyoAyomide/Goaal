// Everything in goaal.db: goals and tasks, the work and chats on them, and earlier versions.
import { chmodSync } from 'node:fs';
import { openDatabase } from './database.ts';
import type { SqlDatabase } from './database.ts';
import { createGoalTables, GOAL_SCHEMA } from './goal-tables.ts';
import type { GoalTables } from './goal-tables.ts';
import { CHAT_SCHEMA, createChatTables } from './chat-tables.ts';
import type { ChatTables } from './chat-tables.ts';
import { createVersionTables, VERSION_SCHEMA } from './version-tables.ts';
import type { VersionTables } from './version-tables.ts';

export const SCHEMA_VERSION = 1;

export interface Tables extends GoalTables {
  chats: ChatTables;
  versions: VersionTables;
  // Whether everything Goaal 1.4 or older kept in files is here too (see layout-move.ts).
  filesMoved(): boolean;
  setFilesMoved(): void;
  // Goals that have chats or versions here but are not saved.
  deletedGoalIds(): string[];
  forgetGoal(goalId: string): void;
  // Runs all of `action` or none of it, also when it uses several of the tables.
  together<T>(action: () => T): T;
  // Writes a complete copy to a new file.
  copyTo(path: string): void;
  close(): void;
}

function prepareSchema(database: SqlDatabase): void {
  const version = (): number => database.all<{ user_version: number }>('PRAGMA user_version')[0].user_version;
  if (version() === SCHEMA_VERSION) return;
  // Two processes can start together: look again once this one holds the lock.
  database.transaction('write', () => {
    if (version() > SCHEMA_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
    if (version() === SCHEMA_VERSION) return;
    database.exec(GOAL_SCHEMA + CHAT_SCHEMA + VERSION_SCHEMA);
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

export function openTables(path: string): Tables {
  const database = openDatabase(path);
  try { prepareSchema(database); }
  catch (error) { database.close(); throw error; }
  const chats = createChatTables(database);
  const versions = createVersionTables(database);
  return {
    ...createGoalTables(database, path),
    chats,
    versions,
    deletedGoalIds: () => database.all<{ id: string }>('SELECT goal_id AS id FROM goal_chats UNION SELECT goal_id FROM versions EXCEPT SELECT id FROM goals').map(row => row.id),
    forgetGoal: goalId => database.transaction('write', () => { chats.removeGoal(goalId); versions.removeGoal(goalId); }),
    filesMoved: () => database.all<{ files_moved: number }>('SELECT files_moved FROM workspace')[0].files_moved === 1,
    setFilesMoved: () => database.run('UPDATE workspace SET files_moved = 1'),
    together: action => database.transaction('write', action),
    copyTo: target => {
      // The file must not exist yet: SQLite in Bun refuses even an empty one. The folder is private.
      database.run('VACUUM INTO ?', target);
      chmodSync(target, 0o600);
    },
    close: () => database.close(),
  };
}
