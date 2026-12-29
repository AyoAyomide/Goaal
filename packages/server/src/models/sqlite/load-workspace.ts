// Puts a whole workspace that was saved elsewhere into a shard, and checks it, in one step: it is all there
// and the same, or nothing is. Nobody sees it until the control database names it.
import type { OldData } from '../old-data/read-old-data.ts';
import type { SqlDatabase } from './database.ts';
import { createShardTables } from './shard-tables.ts';
import type { Kept } from '../../config.ts';
import type { GoalNode } from '../../shared/types.ts';

export interface StoredFile { sha256: string; size: number }

// Everything below runs in the one transaction of loadWorkspace.
const inside = (database: SqlDatabase): SqlDatabase => ({ ...database, transaction: (_kind, action) => action() });

const DATE = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/;
// Dates are numbers in a shard, so the same moment can be written in another way.
const asText = (value: unknown): string => JSON.stringify(value, (_key, item) => typeof item === 'string' && DATE.test(item) ? Date.parse(item) : item);

// Old files have the same fields in another order.
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value;

function check(what: string, expected: unknown, found: unknown): void {
  if (asText(sorted(expected)) !== asText(sorted(found))) throw new Error(`the copy of ${what} is not the same`);
}

const count = (node: GoalNode): number => (node.children ?? []).reduce((sum, child) => sum + count(child), 1);

export function loadWorkspace(database: SqlDatabase, workspaceId: string, { index, tabs, deleted, chats, versions }: OldData, files: StoredFile[], kept: Kept, now = Date.now()): void {
  database.transaction('write', () => {
    const shard = createShardTables(inside(database), kept);
    shard.addWorkspace(workspaceId);
    const tables = shard.workspace(workspaceId);
    for (const { sha256, size } of files) {
      database.run('INSERT INTO files (workspace_id, sha256, size, ready, unused_since) VALUES (?, ?, ?, 1, ?)', workspaceId, sha256, size, now);
    }
    // Without goals, only chats of deleted ones are left.
    if (tabs.length) tables.goals.save(0, index, tabs);
    // The days that a deleted goal is kept begin now.
    for (const { id, tree, revision } of deleted) {
      database.run('INSERT INTO goals (workspace_id, id, position, data, revision, seq, saved_at, deleted_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?)',
        workspaceId, id, JSON.stringify(tree), revision, revision, now, now);
      tables.files.keepDeleted(id, tree);
    }
    database.run('UPDATE shard_workspaces SET oldest_seq = ? WHERE workspace_id = ?', index.oldest ?? 0, workspaceId);
    for (const version of versions) tables.versions.add(version, kept.versions);
    for (const chat of chats) tables.chats.load(chat);

    // Read back the way that Goaal reads it from now on.
    const saved = tables.goals.read();
    // As text, not only as values: the web app compares goals as text.
    if (JSON.stringify(saved.tabs) !== JSON.stringify(tabs)) throw new Error('the copy of the goals is not the same');
    const entries = (goals: typeof index.goals) => goals.map(({ id, changed, savedAt }) => ({ id, changed, savedAt }));
    check('the order and the revisions', [index.revision, index.orderChanged, index.oldest ?? 0, entries(index.goals)], [saved.revision, saved.orderChanged, saved.oldest, entries(saved.goals)]);
    const trees = database.all<{ id: string; data: string }>('SELECT id, data FROM goals WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY id', workspaceId).map(row => [row.id, JSON.parse(row.data)]);
    check('the deleted goals', deleted.map(goal => [goal.id, goal.tree]).sort(([a], [b]) => a! < b! ? -1 : 1), trees);
    const [{ tasks }] = database.all<{ tasks: number }>('SELECT count(*) AS tasks FROM tasks WHERE workspace_id = ?', workspaceId);
    check('the tasks', tabs.reduce((sum, tab) => sum + count(tab.tree), 0), tasks);
    for (const [goalId, all] of Map.groupBy(versions, version => version.goalId)) {
      const found = tables.versions.list(goalId);
      check('the history', Math.min(all.length, kept.versions), found.length);
      const ids = new Set(found.map(version => version.id));
      for (const version of all) {
        if (ids.has(version.id) && Buffer.compare(version.goal, tables.versions.read(goalId, version.id)!.goal!) !== 0) throw new Error('the copy of the history is not the same');
      }
    }
    for (const { goalId, threads, earlier, team, shared } of chats) {
      const found = tables.chats.read(goalId);
      check('the chats and the work', [threads, [...earlier].sort(), team, shared], [found.threads, [...found.earlier].sort(), found.team, found.shared]);
    }
  });
}
