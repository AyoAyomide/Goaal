// Reads what Goaal 1.4 or older kept in files next to its goals: chats, skills and on-call lists, and
// earlier versions. A file that can't be read is named in `problems` and left out: it must not lock
// people out of their goals. The backup keeps it (see move-old-data.ts).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafeId } from '../../shared/short-ids.ts';
import { readOldChats, readText, SHARED_FILE, TEAM_FILE } from '../chat-files.ts';
import { parseOldDatabase } from '../chat-schema.ts';
import type { ChatThread } from '../chat-schema.ts';
import { emptyShared, oldStatusAt, parseShared } from '../chat-shared.ts';
import { emptyTeam, parseTeam } from '../chat-team.ts';
import { errorCode } from '../files.ts';
import { readOldVersions } from '../goal-history.ts';
import type { NewVersion } from '../sqlite/version-tables.ts';
import type { OldChats } from './read-old-data.ts';

// Every goal's chats, up to Goaal 1.0.
export const OLD_CHATS_FILE = 'chats.json';
export const GOAL_FILE = 'goal.json';
export const GOALS_FOLDER = 'goals';
export const DELETED_FOLDER = 'deleted';

// Only a missing folder counts as empty: one that can't be read must not look like one that is.
export const foldersIn = (path: string): Promise<string[]> => readdir(path, { withFileTypes: true }).then(
  entries => entries.filter(entry => entry.isDirectory() && isSafeId(entry.name)).map(entry => entry.name),
  error => { if (errorCode(error) === 'ENOENT') return []; throw error; });

const withStatusTime = (thread: ChatThread): ChatThread => {
  const statusAt = thread.statusAt ?? oldStatusAt(thread.messages);
  return { ...thread, ...(statusAt ? { statusAt } : {}) };
};

async function readAllChatsFile(directory: string): Promise<OldChats[]> {
  const text = await readText(join(directory, OLD_CHATS_FILE));
  if (text === null) return [];
  return [...Map.groupBy(parseOldDatabase(text), thread => thread.goalId)].map(([goalId, threads]) => {
    if (!isSafeId(goalId)) throw new Error('it names an invalid goal ID');
    return {
      goalId, earlier: new Map(), team: emptyTeam(goalId), shared: emptyShared(goalId),
      threads: threads.map(thread => withStatusTime({
        ...thread, revision: 1, agents: thread.lease ? [{ id: thread.lease.agentId, joinedAt: thread.lease.heartbeatAt }] : [],
      })),
    };
  });
}

export interface OldFiles {
  // The same goal can be here twice, such as from Goaal 1.0 and from a later one. The first counts.
  chats: OldChats[];
  // Oldest first, for each goal.
  versions: NewVersion[];
  problems: string[];
}

export async function readOldFiles(directory: string): Promise<OldFiles> {
  const found: OldFiles = { chats: [], versions: [], problems: [] };
  const attempt = async (name: string, action: () => Promise<void>): Promise<void> => {
    try { await action(); }
    catch (error) { found.problems.push(`${name} (${(error as Error).message.split('\n')[0]})`); }
  };
  for (const parent of [GOALS_FOLDER, DELETED_FOLDER]) {
    for (const name of await foldersIn(join(directory, parent))) {
      const folder = join(directory, parent, name);
      await attempt(`the chats in ${parent}/${name}`, async () => {
        const { goalId, threads, messages } = await readOldChats(folder, name);
        const [teamText, shared] = [await readText(join(folder, TEAM_FILE)), await readText(join(folder, SHARED_FILE))];
        let team = emptyTeam(goalId);
        if (teamText !== null) await attempt(`${parent}/${name}/${TEAM_FILE}`, async () => { team = parseTeam(teamText); });
        if (threads.length || messages.size || teamText !== null || shared !== null) {
          for (const { taskId } of threads) messages.delete(taskId);
          found.chats.push({ goalId, threads: threads.map(withStatusTime), earlier: messages, team, shared: parseShared(shared, goalId) });
        }
      });
      await attempt(`the history in ${parent}/${name}`, async () => {
        const { versions, damaged } = await readOldVersions(folder, name);
        found.versions.push(...versions);
        found.problems.push(...damaged.map(path => path.slice(directory.length + 1)));
      });
    }
  }
  await attempt(OLD_CHATS_FILE, async () => { found.chats.push(...await readAllChatsFile(directory)); });
  return found;
}

// The goals in deleted/. A missing or damaged goal.json gives null.
export async function readDeletedGoals(directory: string): Promise<Map<string, unknown>> {
  const goals = new Map<string, unknown>();
  for (const id of await foldersIn(join(directory, DELETED_FOLDER))) {
    const text = await readFile(join(directory, DELETED_FOLDER, id, GOAL_FILE), 'utf8').catch(error => { if (errorCode(error) === 'ENOENT') return 'null'; throw error; });
    try { goals.set(id, (JSON.parse(text) as { tree?: unknown } | null)?.tree ?? null); }
    catch { goals.set(id, null); }
  }
  return goals;
}
