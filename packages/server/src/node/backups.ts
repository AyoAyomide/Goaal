// Copies in the backups folder, so that one damaged file or one mistake never takes the only copy of the
// goals. docs/commands.md says how to put one back.
import { chmodSync } from 'node:fs';
import { mkdir, readdir, rename, rm, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Tab } from '../shared/types.ts';
import { errorCode, exists, writeAtomic } from '../models/files.ts';
import type { SqlDatabase } from '../models/sqlite/database.ts';

export const BACKUPS_FOLDER = 'backups';
const KEPT_BACKUPS = 20;

async function keepNewest(folder: string, pattern: RegExp, kept: number): Promise<void> {
  const names = (await readdir(folder)).filter(name => pattern.test(name)).sort();
  await Promise.all(names.slice(0, -kept).map(name => unlink(join(folder, name)).catch(() => {})));
}

const folderIn = async (directory: string): Promise<string> => {
  const folder = join(directory, BACKUPS_FOLDER);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
};

// The day of the oldest copy of a database. Infinity: there is none.
export async function oldestBackup(directory: string, name: string): Promise<number> {
  const names = await readdir(join(directory, BACKUPS_FOLDER)).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; });
  return Math.min(...names.map(file => new RegExp(`^${name}-(\\d{4}-\\d\\d-\\d\\d)\\.db$`).exec(file)?.[1]).filter(day => day !== undefined).map(day => Date.parse(day)));
}

// The goals before a save that removes some of them, or some of their tasks.
export async function backupGoals(directory: string, revision: number, tabs: Tab[]): Promise<void> {
  const folder = await folderIn(directory);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeAtomic(join(folder, `workspace-${stamp}-r${revision}.json`), JSON.stringify({ revision, workspace: { tabs } }, null, 2) + '\n');
  await keepNewest(folder, /^workspace-.*\.json$/, KEPT_BACKUPS);
}

// One complete copy of a database for each day, such as shard_0-2026-12-28.db. Does nothing when today's is there.
export async function backupDatabase(directory: string, name: string, database: SqlDatabase, days: number): Promise<void> {
  if (!days) return;
  const folder = await folderIn(directory);
  const target = join(folder, `${name}-${new Date().toISOString().slice(0, 10)}.db`);
  if (await exists(target)) return;
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    database.run('VACUUM INTO ?', temporary);
    chmodSync(temporary, 0o600);
    await rename(temporary, target);
  } finally { await rm(temporary, { force: true }); }
  await keepNewest(folder, new RegExp(`^${name}-\\d{4}-\\d\\d-\\d\\d\\.db$`), days);
}
