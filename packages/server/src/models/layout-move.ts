// Moves what Goaal 1.4 or older kept in files next to its goals into the database: chats, skills and on-call
// lists, and earlier versions of goals. Goals go first (see goal-store.ts). Runs with the workspace
// lock held, after a backup. Each goal is saved in one step before its files go, and what is in the
// database already is left alone, so a move that stopped half-way goes on at the next start.
import { cp, mkdir, readdir, readFile, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { isSafeId } from '../shared/short-ids.ts';
import { exists, lockFile, lockGoalChats, moveFolder } from './files.ts';
import { CHAT_FILES, readOldChats, readText, SHARED_FILE, TEAM_FILE } from './chat-files.ts';
import { parseOldDatabase } from './chat-schema.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { oldStatusAt, parseShared } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';
import { parseTeam } from './chat-team.ts';
import type { Team } from './chat-team.ts';
import { readOldVersions, VERSIONS_FOLDER } from './goal-history.ts';
import { KEPT_VERSIONS } from './goal-versions.ts';
import type { Tables } from './sqlite/tables.ts';

// Every goal's chats, up to Goaal 1.0.
export const OLD_CHATS_FILE = 'chats.json';
export const GOAL_FILE = 'goal.json';
export const GOALS_FOLDER = 'goals';
export const DELETED_FOLDER = 'deleted';
const NOT_BACKED_UP = new Set(['backups', 'locks', 'preview.json', 'preview.log']);

// `only` names what to copy; without it, everything.
export async function backupDataFolder(dataDirectory: string, only?: string[]): Promise<string> {
  const backups = join(dataDirectory, 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const target = join(backups, `before-database-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const partial = `${target}.partial`;
  await mkdir(partial, { mode: 0o700 });
  try {
    // Copied entry by entry: cp refuses to copy a folder into itself.
    for (const name of await readdir(dataDirectory)) {
      if (NOT_BACKED_UP.has(name) || name.endsWith('.lock') || name.endsWith('.tmp') || (only && !only.includes(name))) continue;
      await cp(join(dataDirectory, name), join(partial, name), {
        recursive: true, preserveTimestamps: true,
        filter: source => !relative(dataDirectory, source).split(sep).some(part => part.endsWith('.tmp')),
      });
    }
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw new Error(`Could not back up ${dataDirectory} before moving it to the new layout: ${(error as Error).message}. Nothing was changed.`);
  }
  return target;
}

// Adds old chats to those of a goal. A task that has work or a chat there keeps it.
function addChats(tables: Tables, goalId: string, threads: ChatThread[], messages: Map<string, ChatMessage[]>, team?: Team, shared?: SharedChats): void {
  const chats = tables.chats.read(goalId);
  const known = new Set(chats.threads.map(thread => thread.taskId));
  const added = threads.filter(thread => !known.has(thread.taskId)).map((thread): ChatThread => {
    const statusAt = thread.statusAt ?? oldStatusAt(thread.messages);
    return { ...thread, ...(statusAt ? { statusAt } : {}) };
  });
  for (const thread of added) known.add(thread.taskId);
  for (const [taskId, list] of messages) if (!known.has(taskId) && !chats.earlier.has(taskId)) chats.earlier.set(taskId, list);
  // Nothing saved yet: also what the goal's team and members said.
  const isNew = chats.saves === 0;
  tables.chats.save({ ...chats, threads: [...chats.threads, ...added], team: isNew && team ? team : chats.team, shared: isNew && shared ? shared : chats.shared }, { intoDeleted: true });
}

export interface OldFiles {
  dataDirectory: string;
  // The goals that are saved now. Any other goal was deleted.
  saved: Set<string>;
  tables: Tables;
  // Called only when there is something to move, before any file goes. Returns the backup's folder.
  backup: () => Promise<string>;
}

async function moveOldChats({ dataDirectory, saved, tables, backup }: OldFiles): Promise<void> {
  const file = join(dataDirectory, OLD_CHATS_FILE);
  if (!await exists(file)) return;
  // The same lock Goaal 1.0 takes, so a write it has started finishes first.
  const release = await lockFile(file);
  try {
    if (!await exists(file)) return;
    let old: ReturnType<typeof parseOldDatabase>;
    try { old = parseOldDatabase(await readFile(file, 'utf8')); }
    catch (error) { throw new Error(`Could not read ${file}: ${(error as Error).message}. The file was not changed.`); }
    const folder = await backup();
    for (const [goalId, threads] of Map.groupBy(old, thread => thread.goalId)) {
      if (!isSafeId(goalId)) throw new Error(`Invalid goal ID in ${file}. The file was not changed.`);
      if (!saved.has(goalId)) await mkdir(join(dataDirectory, DELETED_FOLDER, goalId), { recursive: true, mode: 0o700 });
      addChats(tables, goalId, threads.map(thread => ({
        ...thread, revision: 1, agents: thread.lease ? [{ id: thread.lease.agentId, joinedAt: thread.lease.heartbeatAt }] : [],
      })), new Map());
    }
    // From here on the database is the only copy in use. The backup gets the final version.
    await rename(file, join(folder, OLD_CHATS_FILE));
  } finally { await release(); }
}

async function moveGoalFiles(folder: string, name: string, { dataDirectory, tables, backup }: OldFiles): Promise<void> {
  const files = [];
  for (const file of [...CHAT_FILES, VERSIONS_FOLDER]) if (await exists(join(folder, file))) files.push(join(folder, file));
  if (!files.length) return;
  const release = await lockGoalChats(dataDirectory, name);
  try {
    const { goalId, threads, messages } = await readOldChats(folder, name);
    const { versions, damaged } = await readOldVersions(folder, goalId);
    await backup();
    let team: Team | undefined;
    const teamText = await readText(join(folder, TEAM_FILE));
    // The backup keeps what can't be read.
    try { if (teamText !== null) team = parseTeam(teamText); }
    catch { damaged.push(join(folder, TEAM_FILE)); }
    addChats(tables, goalId, threads, messages, team, parseShared(await readText(join(folder, SHARED_FILE)), goalId));
    tables.together(() => { for (const version of versions) tables.versions.add(version, KEPT_VERSIONS); });
    for (const file of damaged) console.error(`Could not read ${file}. It is only in the backups folder now.`);
    for (const file of files) await rm(file, { recursive: true, force: true });
  } finally { await release(); }
}

// Returns the goals whose chats could not be read. Their files stay where they are.
export async function moveOldFiles(old: OldFiles): Promise<Map<string, Error>> {
  const { dataDirectory, saved, backup } = old;
  await moveOldChats(old);
  const goals = join(dataDirectory, GOALS_FOLDER);
  const deleted = join(dataDirectory, DELETED_FOLDER);
  const list = (folder: string) => readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of await list(goals)) {
    const path = join(goals, entry.name);
    // The goals themselves are in the database.
    if (entry.isFile() && entry.name.endsWith('.json')) {
      await backup();
      await unlink(path);
    }
    if (!entry.isDirectory()) continue;
    if (saved.has(entry.name)) {
      if (!await exists(join(path, GOAL_FILE))) continue;
      await backup();
      await rm(join(path, GOAL_FILE), { force: true });
    }
    else if (isSafeId(entry.name)) {
      await mkdir(deleted, { recursive: true, mode: 0o700 });
      const target = join(deleted, entry.name);
      await moveFolder(path, await exists(target) ? `${target}-${Date.now()}` : target);
    }
  }
  const broken = new Map<string, Error>();
  for (const parent of [goals, deleted]) {
    for (const entry of await list(parent)) {
      if (!entry.isDirectory()) continue;
      const folder = join(parent, entry.name);
      try { await moveGoalFiles(folder, entry.name, old); }
      catch (error) { broken.set(entry.name, error as Error); }
      if (parent === goals) await rmdir(folder).catch(() => {});
    }
  }
  await rmdir(goals).catch(() => {});
  return broken;
}
