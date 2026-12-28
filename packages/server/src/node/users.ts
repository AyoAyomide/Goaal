// The goals of each signed-in user on Node.js: one SQLite file for each, in users/ in the data folder.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Users } from '../access/signed-in.ts';
import type { Settings } from '../config.ts';
import { openDatabase } from '../models/sqlite/database.ts';
import type { SqlDatabase } from '../models/sqlite/database.ts';
import { createUserGoals } from '../models/user-goals.ts';
import type { ToolAnswer, UserGoals } from '../models/user-goals.ts';

const MAX_OPEN = 100;
// The same as USER_LIMITER in wrangler.jsonc.
export const REQUESTS_A_MINUTE = 300;

interface OpenUser { goals: UserGoals; database: SqlDatabase; busy: number }

export interface NodeUsers extends Users {
  callTool(userId: string, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  close(): void;
}

// A hash, because a user ID can hold anything, and some disks see "Sam" and "sam" as one name.
export const userDatabasePath = (directory: string, userId: string): string =>
  join(resolve(directory), 'users', createHash('sha256').update(userId).digest('hex'), 'goaal.db');

export function createUsers(directory: string, settings: Settings): NodeUsers {
  // The one used last is at the end.
  const users = new Map<string, OpenUser>();

  function open(userId: string): OpenUser {
    const path = userDatabasePath(directory, userId);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    const database = openDatabase(path);
    try { return { goals: createUserGoals(database, settings), database, busy: 0 }; }
    catch (error) {
      database.close();
      throw error;
    }
  }

  function closeUnused(): void {
    for (const [userId, { database, busy }] of users) {
      if (users.size <= MAX_OPEN) return;
      if (busy) continue;
      users.delete(userId);
      database.close();
    }
  }

  async function use<T>(userId: string, action: (goals: UserGoals) => Promise<T>): Promise<T> {
    const user = users.get(userId) ?? open(userId);
    users.delete(userId);
    users.set(userId, user);
    user.busy++;
    try { return await action(user.goals); }
    finally {
      user.busy--;
      closeUnused();
    }
  }

  let minute = 0;
  let asked = new Map<string, number>();

  return {
    answer: (userId, request) => use(userId, goals => goals.fetch(request)),
    callTool: (userId, name, args) => use(userId, goals => goals.callTool(name, args)),
    mayAsk(userId) {
      const now = Math.floor(Date.now() / 60_000);
      if (now !== minute) [minute, asked] = [now, new Map()];
      const count = (asked.get(userId) ?? 0) + 1;
      asked.set(userId, count);
      return count <= REQUESTS_A_MINUTE;
    },
    close() {
      for (const { database } of users.values()) database.close();
      users.clear();
    },
  };
}
