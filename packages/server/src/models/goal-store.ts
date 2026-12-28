// Where goals are saved: goaal.db, a SQLite file (see sqlite/tables.ts). Goals saved by
// Goaal 1.4 or older, as JSON files, are moved into it once. Callers that write hold the workspace lock.
//
// workspace.json stays as a small marker. It names this layout, so that older versions stop and
// ask for an update, and its file time changes with every save, so that listeners notice.
import { readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { isSafeId } from '../shared/short-ids.ts';
import type { GoalNode, Tab } from '../shared/types.ts';
import { errorCode, exists, writeAtomic } from './files.ts';
import type { GoalIndex } from './sqlite/goal-tables.ts';
import { openTables } from './sqlite/tables.ts';
import type { Tables } from './sqlite/tables.ts';
import { GOAL_FORMAT } from './goal-rules.ts';
import { GOAL_FILE } from './layout-move.ts';

export const INDEX_FORMAT = 'goaal-workspace-index';
export const DATABASE_FILE = 'goaal.db';
// 1: goals/<goal-id>.json (Goaal 1.0). 2: goals/<goal-id>/goal.json. 3: goaal.db.
export const LAYOUT_VERSION = 3;
// Goaal 1.0 knows no layout numbers, but refuses an index without a list of goals.
const MARKER = JSON.stringify({ format: INDEX_FORMAT, version: LAYOUT_VERSION, database: DATABASE_FILE }, null, 2) + '\n';

// Parsed JSON before it is checked: any property may hold anything.
type Untrusted = { [key: string]: unknown } | null | undefined;

export interface StoredGoals {
  // none: nothing saved yet. json: Goaal 1.4 or older files. single: one workspace.json with everything,
  // such as a backup copied back; it replaces what is in the database on the next save.
  from: 'none' | 'database' | 'json' | 'single';
  revision: number;
  // The revision in the database, which the next save replaces.
  stored: number;
  // Not checked yet.
  tabs: Tab[];
  index: GoalIndex | null;
}

export function createGoalStore(dataDirectory: string, goalsDirectory: string) {
  const file = join(dataDirectory, 'workspace.json');
  const databasePath = join(dataDirectory, DATABASE_FILE);
  const invalid = () => new Error(`Invalid workspace file: ${file}. Restore a valid backup from the backups folder before saving.`);

  // Kept open between calls, and opened again when the file was replaced.
  let open: { tables: Tables; identity: string } | undefined;
  const identity = (): string | null => {
    const info = statSync(databasePath, { bigint: true, throwIfNoEntry: false });
    return info ? `${info.dev}:${info.ino}` : null;
  };
  function close(): void {
    open?.tables.close();
    open = undefined;
  }
  function tables(): Tables {
    if (open && open.identity === identity()) return open.tables;
    close();
    const opened = openTables(databasePath);
    open = { tables: opened, identity: identity()! };
    return opened;
  }

  function validIndex(index: { [key: string]: unknown }): index is { [key: string]: unknown } & GoalIndex {
    const revisionOk = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
    return Boolean(revisionOk(index.revision) && revisionOk(index.orderChanged) && Array.isArray(index.goals) && index.goals.length <= 500 &&
      index.goals.every((goal: Untrusted) => goal && isSafeId(goal.id) && revisionOk(goal.changed) && revisionOk(goal.created)) &&
      index.deleted && typeof index.deleted === 'object' && Object.values(index.deleted).every(revisionOk));
  }

  function readDatabase(): StoredGoals {
    const { tabs, ...index } = tables().read();
    return index.revision
      ? { from: 'database', revision: index.revision, stored: index.revision, tabs, index }
      : { from: 'none', revision: 0, stored: 0, tabs: [], index: null };
  }

  // Goals saved by Goaal 1.4 or older.
  async function readJson(saved: { [key: string]: unknown }): Promise<StoredGoals> {
    if (!validIndex(saved)) throw invalid();
    const pathOf = (id: string): string => saved.version === 2 ? join(goalsDirectory, id, GOAL_FILE) : join(goalsDirectory, `${id}.json`);
    const goals = await Promise.all(saved.goals.map(async ({ id, changed, created }) => {
      const path = pathOf(id);
      let goal: Untrusted;
      let savedAt: string;
      try {
        goal = JSON.parse(await readFile(path, 'utf8'));
        savedAt = (await stat(path)).mtime.toISOString();
      } catch (error) {
        if (errorCode(error) === 'ENOENT') throw new Error(`Missing goal file: ${path}. Restore a backup from the backups folder before saving.`);
        if (error instanceof SyntaxError) throw new Error(`Invalid goal file: ${path}. Restore a backup from the backups folder before saving.`);
        throw error;
      }
      if (goal?.format !== GOAL_FORMAT || goal.id !== id) throw new Error(`Invalid goal file: ${path}. Restore a backup from the backups folder before saving.`);
      return { entry: { id, changed, created, savedAt }, tab: { id, tree: goal.tree as GoalNode } };
    }));
    return {
      from: 'json', revision: saved.revision, stored: 0, tabs: goals.map(goal => goal.tab),
      index: { revision: saved.revision, orderChanged: saved.orderChanged, goals: goals.map(goal => goal.entry), deleted: saved.deleted },
    };
  }

  async function read(): Promise<StoredGoals> {
    let saved: Untrusted;
    try { saved = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error instanceof SyntaxError) throw invalid();
      if (errorCode(error) !== 'ENOENT') throw error;
      // The marker is written after the first save, so a crash in between leaves only the database.
      return await exists(databasePath) ? readDatabase() : { from: 'none', revision: 0, stored: 0, tabs: [], index: null };
    }
    if (saved?.format === INDEX_FORMAT) {
      if (typeof saved.version === 'number' && saved.version > LAYOUT_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
      if (saved.version !== LAYOUT_VERSION) return readJson(saved);
      // Opening a missing file would make an empty one, and all goals would seem gone.
      if (!await exists(databasePath)) throw new Error(`Missing database: ${databasePath}. Restore a backup from the backups folder before saving.`);
      return readDatabase();
    }
    const tabs = (saved?.workspace as Untrusted)?.tabs;
    if (!Number.isSafeInteger(saved?.revision) || (saved!.revision as number) < 0 || !Array.isArray(tabs)) throw invalid();
    const stored = await exists(databasePath) ? tables().read().revision : 0;
    // Later than anything saved so far, so that open pages notice the restored goals.
    const revision = stored ? Math.max(stored + 1, saved!.revision as number) : saved!.revision as number;
    return { from: 'single', revision, stored, tabs, index: null };
  }

  async function mark(): Promise<void> {
    if (await readFile(file, 'utf8').catch(() => null) !== MARKER) return writeAtomic(file, MARKER);
    const now = new Date();
    await utimes(file, now, now);
  }

  return {
    file,
    databasePath,
    read,
    close,
    tables,
    // Null until something is saved: opening a missing database would make an empty one.
    existing: (): Tables | null => identity() === null ? null : tables(),
    // Whether the goals are still in the JSON files of Goaal 1.4 or older.
    async isOld(): Promise<boolean> {
      const saved = await readFile(file, 'utf8').then(text => JSON.parse(text) as Untrusted, () => null);
      return saved?.format === INDEX_FORMAT && typeof saved.version === 'number' && saved.version < LAYOUT_VERSION;
    },
    // What the database holds now, also when a backup was copied over workspace.json.
    readStored: async (): Promise<Tab[]> => await exists(databasePath) ? tables().read().tabs : [],
    // `also` is saved in the same step.
    async save(stored: number, index: GoalIndex, changed: Tab[], also?: (tables: Tables) => void): Promise<void> {
      const opened = tables();
      opened.save(stored, index, changed, also && (() => also(opened)));
      await mark();
    },
    // Moves the goals of Goaal 1.4 or older into the database. `goals` was read under the same lock, and
    // `backup` copies the data folder. The marker is what switches over: until it is written, the
    // JSON files are the goals, and the next start begins again.
    async moveJson({ index, tabs }: StoredGoals, backup: () => Promise<string>): Promise<void> {
      const folder = await backup();
      let copied = false;
      const temporary = join(dataDirectory, `${DATABASE_FILE}.${randomUUID()}.tmp`);
      const leftovers = (path: string) => Promise.all(['', '-wal', '-shm'].map(end => rm(path + end, { force: true })));
      try {
        const copy = openTables(temporary);
        try {
          // An empty database is at revision 0.
          const next = { ...index!, revision: Math.max(1, index!.revision) };
          copy.save(0, next, tabs);
          const { tabs: moved, ...movedIndex } = copy.read();
          if (JSON.stringify(moved) !== JSON.stringify(tabs) || !isDeepStrictEqual(movedIndex, next)) {
            throw new Error('Could not move the goals to the new database: the copy is not the same. Nothing was changed.');
          }
        } finally { copy.close(); }
        close();
        await leftovers(databasePath);
        await rename(temporary, databasePath);
        copied = true;
      } finally {
        await leftovers(temporary);
        // Nothing has changed, and the next read tries again: without this, each try would leave a full copy.
        if (!copied) await rm(folder, { recursive: true, force: true });
      }
      await mark();
    },
  };
}
