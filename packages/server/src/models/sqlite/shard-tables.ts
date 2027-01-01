// A shard: the goals of many workspaces in one database. Every shard has the same tables. Only
// models/shard.ts uses them, after the gateway has checked who asks, and every question here names the
// workspace. All times are milliseconds since 1970.
import { AGENT_SCHEMA, createAgentTables } from './agent-tables.ts';
import type { AgentTables } from './agent-tables.ts';
import type { ChatTables } from './chat-tables.ts';
import type { SqlDatabase } from './database.ts';
import { createFolderTables, FOLDER_SCHEMA } from './folder-tables.ts';
import { createFileTables } from './file-tables.ts';
import type { FileTables } from './file-tables.ts';
import type { GoalIndex, GoalTables, VersionTables } from './goal-tables.ts';
import { ARRIVAL_SCHEMA, createArrivalTables } from './arrival-tables.ts';
import type { ArrivalTables } from './arrival-tables.ts';
import { createHistoryTables, HISTORY_SCHEMA } from './history-tables.ts';
import type { HistoryTables } from './history-tables.ts';
import { createPersonTables, PERSON_SCHEMA } from './person-tables.ts';
import { prepareSchema } from './schema.ts';
import { createShareTables, SHARE_SCHEMA } from './share-tables.ts';
import type { ShareTables } from './share-tables.ts';
import { createRoom, SIZE_TRIGGERS, versionsToRemove } from './size-tables.ts';
import { createShardChatTables } from './shard-chat-tables.ts';
import type { WorkspaceDelta } from '../goal-rules.ts';
import type { PersonTeams } from '../person-view.ts';
import ChangedError from '../../errors/changedError.ts';
import RefusedError from '../../errors/refusedError.ts';
import { taskStates } from '../../shared/task-state.ts';
import { isSampleGoal } from '../../shared/templates.ts';
import type { GoalNode, GoalVersion, Tab } from '../../shared/types.ts';
import type { GoalLimits, Kept } from '../../config.ts';

const SCHEMA_VERSION = 1;
const DAY = 24 * 60 * 60 * 1000;

// goals: a goal with its tasks is one JSON value. `revision` is when its content last changed, and `seq`
// when anything did, also its place or that it was deleted. Another folder is a new `revision` too. Both count the saves of the workspace
// (shard_workspaces.seq), so "what changed since save 41" is one question. `order_seq` is the last save that
// moved, added or deleted a goal, or changed the list of folders. A browser from before `oldest_seq` may have missed a deletion.
// `data_bytes` is how much it stores: see size-tables.ts.
// `move_run` is the last try to move the workspace: see move-tables.ts.
// tasks, task_search and attachments are made from the goal, for lists and lookups.
// files: see file-tables.ts. shares: see share-tables.ts. agents: see agent-tables.ts. folders and goal_folders: see folder-tables.ts. person_teams: see person-tables.ts. arrivals: see arrival-tables.ts. versions and history_files: see history-tables.ts.
const SHARD_SCHEMA = `
  CREATE TABLE shard_workspaces (
    workspace_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'moving', 'deleting')),
    seq INTEGER NOT NULL DEFAULT 0,
    order_seq INTEGER NOT NULL DEFAULT 0,
    oldest_seq INTEGER NOT NULL DEFAULT 0,
    move_run INTEGER NOT NULL DEFAULT 0,
    data_bytes INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE goals (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    code TEXT,
    position INTEGER NOT NULL,
    data TEXT NOT NULL,
    revision INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    saved_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY (workspace_id, id)
  ) STRICT;
  CREATE INDEX goals_seq ON goals (workspace_id, seq);
  CREATE INDEX goals_order ON goals (workspace_id, deleted_at, position, id);
  CREATE INDEX goals_code ON goals (workspace_id, code);
  CREATE INDEX goals_deleted ON goals (deleted_at) WHERE deleted_at IS NOT NULL;

  CREATE TABLE tasks (
    row_id INTEGER PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    id TEXT NOT NULL,
    short_id TEXT,
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'review', 'complete')),
    assignee TEXT,
    deadline TEXT,
    UNIQUE (workspace_id, goal_id, id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX tasks_short_id ON tasks (workspace_id, short_id);
  CREATE INDEX tasks_assignee ON tasks (workspace_id, assignee, state);
  CREATE INDEX tasks_deadline ON tasks (workspace_id, deadline) WHERE deadline IS NOT NULL;

  CREATE VIRTUAL TABLE task_search USING fts5(workspace, title, notes, content='', contentless_delete=1, prefix='2 3');
  CREATE TRIGGER tasks_removed AFTER DELETE ON tasks BEGIN
    DELETE FROM task_search WHERE rowid = old.row_id;
  END;
${HISTORY_SCHEMA}
  CREATE TABLE files (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
    unused_since INTEGER,
    PRIMARY KEY (workspace_id, sha256)
  ) STRICT;

  CREATE TABLE attachments (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    details TEXT NOT NULL,
    PRIMARY KEY (workspace_id, goal_id, task_id, id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX attachments_file ON attachments (workspace_id, sha256);

  CREATE TABLE work (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    status_at INTEGER,
    request TEXT NOT NULL,
    context TEXT NOT NULL,
    checkpoint TEXT NOT NULL,
    agents TEXT NOT NULL,
    PRIMARY KEY (workspace_id, goal_id, task_id),
    UNIQUE (workspace_id, id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE claims (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    heartbeat_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, goal_id, task_id),
    FOREIGN KEY (workspace_id, goal_id, task_id) REFERENCES work (workspace_id, goal_id, task_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE goal_chats (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    saves INTEGER NOT NULL,
    work_changes INTEGER NOT NULL,
    message_changes INTEGER NOT NULL,
    team TEXT,
    shared TEXT,
    PRIMARY KEY (workspace_id, goal_id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE messages (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    reply_to TEXT,
    body TEXT NOT NULL,
    PRIMARY KEY (workspace_id, goal_id, task_id, sequence),
    UNIQUE (workspace_id, goal_id, id),
    UNIQUE (workspace_id, goal_id, task_id, author_kind, author_id, request_id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX messages_reply ON messages (workspace_id, goal_id, reply_to) WHERE reply_to IS NOT NULL;
${SIZE_TRIGGERS}
`;

export interface WorkspaceTables {
  goals: GoalTables & {
    // Reads only the goals that changed after `since`. Null: too old to tell, or from the future.
    readSince(since: number): WorkspaceDelta | null;
    // 0 until something is saved. Reads no goals.
    revision(): number;
  };
  versions: VersionTables;
  files: Omit<FileTables, 'saveGoal'> & {
    // Notes which files a deleted goal has, when it was deleted somewhere else.
    keepDeleted(goalId: string, tree: GoalNode): void;
  };
  chats: ChatTables;
  shares: ShareTables;
  agents: AgentTables;
  // Of someone who is not the owner.
  agentsOf(personId: string): AgentTables;
  teams: PersonTeams;
  arrivals: ArrivalTables;
}

export interface ShardTables {
  addWorkspace(workspaceId: string): void;
  // Removes a workspace that nothing was ever saved in. False: there is something in it.
  dropUnused(workspaceId: string): boolean;
  // Closes a workspace with only the goal that everyone starts with, when nobody changed it or used it. Deleted goals count
  // too. In one step, so that nothing can be saved in between. True: it is closed, maybe since an earlier try.
  closeSample(workspaceId: string): boolean;
  // Undoes that.
  reopenSample(workspaceId: string): void;
  // The same for one whose goals are all gone. False: there are some.
  closeEmpty(workspaceId: string): boolean;
  // Deleted ones do not count. `withPlaybooks`: these are kept like goals, but nobody calls them that.
  countGoals(workspaceId: string, withPlaybooks?: boolean): number;
  goalIds(workspaceId: string): string[];
  // Nobody can use it from now on.
  closeWorkspace(workspaceId: string): void;
  // The goals of one workspace, in the form that the rest of the server knows. They refuse a workspace
  // that this shard does not hold, or that is being moved or deleted. `most`: how much it can store.
  // `most` can change while this is in use.
  workspace(workspaceId: string, most?: Pick<GoalLimits, 'dataBytes' | 'historyBytes'>): WorkspaceTables;
  history: HistoryTables;
  // Removes the goals that were deleted too long ago.
  removeOldGoals(now: number): void;
  // The workspaces with files that are not being moved or deleted.
  withFiles(): string[];
}

interface Task { short_id: string | null; title: string; state: string; assignee: string | null; deadline: string | null; notes: string }

// SQLite text can't hold half an emoji, and may stop at a zero character. The goal itself has the exact text.
const plain = (value: unknown): string | null => typeof value === 'string' ? value.replace(/[\0\p{Surrogate}]/gu, '\uFFFD') : null;

export function tasksOf(root: GoalNode): Map<string, Task> {
  const states = taskStates(root);
  const tasks = new Map<string, Task>();
  const visit = (node: GoalNode): void => {
    tasks.set(node.id, {
      short_id: plain(node.shortId), title: plain(node.title) ?? '', state: states.get(node.id)!,
      assignee: plain(node.assignee), deadline: plain(node.deadline), notes: plain(node.notes) ?? '',
    });
    node.children?.forEach(visit);
  };
  visit(root);
  return tasks;
}

const time = (milliseconds: number): string => new Date(milliseconds).toISOString();

// A deleted goal is hidden at once. Its history and chats stay for `deletedDays`, in case it comes back. Only the
// newest `deletedGoals` stay: without that, someone could fill the shard by adding and deleting goals.
export function createShardTables(database: SqlDatabase, { deletedGoals, deletedDays }: Omit<Kept, 'versions'>): ShardTables {
  prepareSchema(database, SCHEMA_VERSION, SHARD_SCHEMA);
  database.exec(SHARE_SCHEMA);
  database.exec(AGENT_SCHEMA);
  database.exec(FOLDER_SCHEMA);
  database.exec(PERSON_SCHEMA);
  database.exec(ARRIVAL_SCHEMA);

  // Only inside a transaction. The rows of tasks, chats and versions go with the goal.
  function forget(goals: { workspaceId: string; id: string; seq: number }[]): void {
    for (const { workspaceId, id, seq } of goals) {
      database.run('UPDATE shard_workspaces SET oldest_seq = MAX(oldest_seq, ?) WHERE workspace_id = ?', seq, workspaceId);
      database.run('DELETE FROM goals WHERE workspace_id = ? AND id = ?', workspaceId, id);
    }
  }

  function workspace(workspaceId: string, limits: Pick<GoalLimits, 'dataBytes' | 'historyBytes'> = { dataBytes: Infinity, historyBytes: Infinity }): WorkspaceTables {
    const room = createRoom(database, workspaceId, limits, ({ id, seq }) => forget([{ workspaceId, id, seq }]));

    function current(): { seq: number; order_seq: number; oldest_seq: number } {
      const [row] = database.all<{ seq: number; order_seq: number; oldest_seq: number }>("SELECT seq, order_seq, oldest_seq FROM shard_workspaces WHERE workspace_id = ? AND status = 'active'", workspaceId);
      if (!row) throw new RefusedError(503, 'Your goals are being moved. Try again soon.');
      return row;
    }

    // Writes only the tasks that differ from the saved ones. True: there are new ones.
    function saveTasks(goalId: string, before: GoalNode | null, tree: GoalNode): boolean {
      const old = before ? tasksOf(before) : new Map<string, Task>();
      let adds = false;
      for (const [id, task] of tasksOf(tree)) {
        const { short_id, title, state, assignee, deadline, notes } = task;
        const saved = old.get(id);
        old.delete(id);
        adds ||= !saved;
        const same = (...keys: (keyof Task)[]): boolean => saved !== undefined && keys.every(key => saved[key] === task[key]);
        if (!same('short_id', 'title', 'state', 'assignee', 'deadline')) {
          database.run(`INSERT INTO tasks (workspace_id, goal_id, id, short_id, title, state, assignee, deadline) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (workspace_id, goal_id, id) DO UPDATE SET short_id = excluded.short_id, title = excluded.title, state = excluded.state, assignee = excluded.assignee, deadline = excluded.deadline`,
          workspaceId, goalId, id, short_id, title, state, assignee, deadline);
        }
        if (!same('title', 'notes')) {
          const [{ row_id: row }] = database.all<{ row_id: number }>('SELECT row_id FROM tasks WHERE workspace_id = ? AND goal_id = ? AND id = ?', workspaceId, goalId, id);
          database.run('DELETE FROM task_search WHERE rowid = ?', row);
          database.run('INSERT INTO task_search (rowid, workspace, title, notes) VALUES (?, ?, ?, ?)', row, workspaceId, title, notes);
        }
      }
      for (const id of old.keys()) database.run('DELETE FROM tasks WHERE workspace_id = ? AND goal_id = ? AND id = ?', workspaceId, goalId, id);
      return adds;
    }

    const { saveGoal: saveFiles, ...files } = createFileTables(database, workspaceId, () => { current(); }, room);

    const folderTables = createFolderTables(database, workspaceId);
    const tabOf = (id: string, data: string, folderId: string | undefined): Tab => ({ id, tree: JSON.parse(data) as GoalNode, ...(folderId === undefined ? {} : { folderId }) });

    const goals: WorkspaceTables['goals'] = {
      read: () => database.transaction('read', () => {
        const { seq, order_seq: orderChanged, oldest_seq: oldest } = current();
        const rows = database.all<{ id: string; data: string; revision: number; savedAt: number }>('SELECT id, data, revision, saved_at AS savedAt FROM goals WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY position', workspaceId);
        const deleted = database.all<{ id: string; seq: number }>('SELECT id, seq FROM goals WHERE workspace_id = ? AND deleted_at IS NOT NULL', workspaceId);
        const { folders, places } = folderTables.read();
        return {
          revision: seq, orderChanged, oldest, folders, places,
          // Nothing uses the save that created a goal, so it is not kept here.
          goals: rows.map(({ id, revision, savedAt }) => ({ id, changed: revision, created: 0, savedAt: time(savedAt) })),
          deleted: Object.fromEntries(deleted.map(row => [row.id, row.seq])),
          tabs: rows.map(({ id, data }) => tabOf(id, data, places.get(id))),
        };
      }),
      revision: () => current().seq,
      readSince: since => database.transaction('read', () => {
        const { seq: revision, oldest_seq: oldest } = current();
        if (since < Math.max(1, oldest) || since > revision) return null;
        const order = database.all<{ id: string }>('SELECT id FROM goals WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY position', workspaceId).map(row => row.id);
        // A goal that only moved has a new `seq`, but `order` says enough about it.
        const changed = since === revision ? [] : database.all<{ id: string; data: string }>('SELECT id, data FROM goals WHERE workspace_id = ? AND seq > ? AND revision > ? AND deleted_at IS NULL ORDER BY position', workspaceId, since, since);
        const { folders, places } = folderTables.read();
        return { revision, since, order, folders, changed: changed.map(({ id, data }) => tabOf(id, data, places.get(id))) };
      }),
      save: (expected, index: GoalIndex, changed: Tab[], also) => database.transaction('write', () => {
        if (current().seq !== expected) throw new ChangedError();
        if (!(index.revision > expected)) throw new Error('A save needs a higher revision than the one before.');
        const saved = new Map(database.all<{ id: string; position: number; revision: number; deleted: number }>('SELECT id, position, revision, deleted_at IS NOT NULL AS deleted FROM goals WHERE workspace_id = ?', workspaceId).map(row => [row.id, row]));
        const trees = new Map(changed.map(({ id, tree }) => [id, tree]));
        let growth = -room.used();
        let adds = false;

        index.goals.forEach(({ id, changed: revision, savedAt }, position) => {
          const old = saved.get(id);
          saved.delete(id);
          const tree = trees.get(id);
          if (tree) {
            const [before] = old && !old.deleted ? database.all<{ data: string }>('SELECT data FROM goals WHERE workspace_id = ? AND id = ?', workspaceId, id) : [];
            database.run(`INSERT INTO goals (workspace_id, id, code, position, data, revision, seq, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (workspace_id, id) DO UPDATE SET code = excluded.code, position = excluded.position, data = excluded.data, revision = excluded.revision, seq = excluded.seq, saved_at = excluded.saved_at, deleted_at = NULL`,
            workspaceId, id, plain(tree.code), position, JSON.stringify(tree), revision, index.revision, Date.parse(savedAt));
            const oldTree = before ? JSON.parse(before.data) as GoalNode : null;
            if (saveTasks(id, oldTree, tree)) adds = true;
            saveFiles(id, oldTree, tree);
          } else if (!old || old.deleted) throw new Error(`Goal ${id} is new, but its tasks were not given.`);
          else if (old.position !== position || old.revision !== revision) database.run('UPDATE goals SET position = ?, revision = ?, seq = ? WHERE workspace_id = ? AND id = ?', position, revision, index.revision, workspaceId, id);
        });

        for (const { id, deleted } of saved.values()) {
          if (deleted) continue;
          // It may be removed for good from now on, when room is needed.
          growth -= room.goal(id);
          database.run('UPDATE goals SET deleted_at = ?, seq = ? WHERE workspace_id = ? AND id = ?', Date.now(), index.revision, workspaceId, id);
          database.run('DELETE FROM tasks WHERE workspace_id = ? AND goal_id = ?', workspaceId, id);
        }
        if (index.folders) folderTables.save(index.folders, index.places!);
        growth += room.used();
        forget(database.all<{ workspaceId: string; id: string; seq: number }>('SELECT workspace_id AS workspaceId, id, seq FROM goals WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY seq DESC, id LIMIT -1 OFFSET ?', workspaceId, deletedGoals));
        database.run('UPDATE shard_workspaces SET seq = ?, order_seq = ? WHERE workspace_id = ?', index.revision, index.orderChanged, workspaceId);
        also?.();
        room.settle(growth, adds);
      }),
    };

    return {
      goals,
      files: { ...files, keepDeleted: (goalId, tree) => saveFiles(goalId, null, tree) },
      chats: createShardChatTables(database, workspaceId, current, room),
      shares: createShareTables(database, workspaceId, current),
      agents: createAgentTables(database, workspaceId, current),
      agentsOf: personId => createAgentTables(database, workspaceId, current, personId),
      teams: createPersonTables(database, workspaceId, current),
      arrivals: createArrivalTables(database, workspaceId, current, room, limits),
      versions: {
        list: goalId => database.all<Omit<GoalVersion, 'savedAt'> & { savedAt: number }>('SELECT id, title, saved_at AS savedAt, tasks FROM versions WHERE workspace_id = ? AND goal_id = ? ORDER BY saved_at DESC, number DESC', workspaceId, goalId)
          .map(row => ({ ...row, savedAt: time(row.savedAt) })),
        read: (goalId, id) => database.all<{ file: string; goal: Uint8Array | null }>('SELECT file, goal FROM versions WHERE workspace_id = ? AND goal_id = ? AND id = ?', workspaceId, goalId, id)[0] ?? null,
        add({ goalId, id, title, savedAt, tasks, images, goal }, kept) {
          database.run('INSERT OR IGNORE INTO versions (workspace_id, goal_id, id, title, saved_at, tasks, images, goal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', workspaceId, goalId, id, plain(title), Date.parse(savedAt), tasks, JSON.stringify(images), goal);
          database.run('DELETE FROM versions WHERE number IN (SELECT number FROM versions WHERE workspace_id = ? AND goal_id = ? ORDER BY saved_at DESC, number DESC LIMIT -1 OFFSET ?)', workspaceId, goalId, kept);
          // Never the one of this save. Their numbers say when they came here, which is later for a goal that was moved.
          const { historyBytes } = limits;
          if (historyBytes !== Infinity) {
            const all = database.all<{ number: number; goalId: string; id: string; bytes: number }>(`SELECT number, goal_id AS goalId, id, coalesce(octet_length(goal), size, 0) AS bytes
              FROM versions LEFT JOIN history_files USING (workspace_id, file) WHERE workspace_id = ? ORDER BY saved_at, number`, workspaceId);
            const removed = versionsToRemove(all.filter(version => version.goalId !== goalId || version.id !== id), all.reduce((sum, { bytes }) => sum + bytes, 0) - historyBytes);
            if (removed.length) database.run('DELETE FROM versions WHERE number IN (SELECT value FROM json_each(?))', JSON.stringify(removed));
          }
        },
      },
    };
  }

  return {
    addWorkspace: workspaceId => database.run('INSERT INTO shard_workspaces (workspace_id) VALUES (?)', workspaceId),
    dropUnused: workspaceId => database.transaction('write', () => {
      database.run('DELETE FROM shard_workspaces WHERE workspace_id = ? AND seq = 0 AND NOT EXISTS (SELECT 1 FROM files WHERE files.workspace_id = shard_workspaces.workspace_id)', workspaceId);
      return !database.all('SELECT 1 FROM shard_workspaces WHERE workspace_id = ?', workspaceId).length;
    }),
    closeSample: workspaceId => database.transaction('write', () => {
      const [found] = database.all<{ status: string }>('SELECT status FROM shard_workspaces WHERE workspace_id = ?', workspaceId);
      if (found?.status !== 'active') return found?.status === 'deleting';
      const [goal, ...more] = database.all<{ id: string; data: string; deleted: number }>('SELECT id, data, deleted_at IS NOT NULL AS deleted FROM goals WHERE workspace_id = ? LIMIT 2', workspaceId);
      if (!goal || more.length || goal.deleted || !isSampleGoal(goal.id, JSON.parse(goal.data) as GoalNode)) return false;
      if (['files', 'work', 'goal_chats', 'messages', 'shares'].some(table => database.all(`SELECT 1 FROM ${table} WHERE workspace_id = ? LIMIT 1`, workspaceId).length)) return false;
      database.run("UPDATE shard_workspaces SET status = 'deleting' WHERE workspace_id = ?", workspaceId);
      return true;
    }),
    reopenSample: workspaceId => database.run("UPDATE shard_workspaces SET status = 'active' WHERE workspace_id = ? AND status = 'deleting'", workspaceId),
    closeEmpty: workspaceId => database.transaction('write', () => {
      const [found] = database.all<{ status: string }>('SELECT status FROM shard_workspaces WHERE workspace_id = ?', workspaceId);
      if (found?.status !== 'active') return found?.status === 'deleting';
      if (database.all('SELECT 1 FROM goals WHERE workspace_id = ? AND deleted_at IS NULL LIMIT 1', workspaceId).length) return false;
      database.run("UPDATE shard_workspaces SET status = 'deleting' WHERE workspace_id = ?", workspaceId);
      return true;
    }),
    goalIds: workspaceId => database.all<{ id: string }>('SELECT id FROM goals WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY position, id', workspaceId).map(row => row.id),
    // The text is searched first, because reading the JSON of every goal is slow.
    countGoals: (workspaceId, withPlaybooks = true) => database.all<{ count: number }>(`SELECT count(*) AS count FROM goals WHERE workspace_id = ? AND deleted_at IS NULL
      ${withPlaybooks ? '' : `AND (instr(data, '"playbook":true') = 0 OR json_extract(data, '$.playbook') IS NOT 1)`}`, workspaceId)[0]!.count,
    closeWorkspace: workspaceId => database.run("UPDATE shard_workspaces SET status = 'deleting' WHERE workspace_id = ?", workspaceId),
    workspace,
    history: createHistoryTables(database),
    // A workspace that is being moved is left alone, so that the copy stays the same.
    removeOldGoals: now => database.transaction('write', () => forget(database.all<{ workspaceId: string; id: string; seq: number }>(`
      SELECT goals.workspace_id AS workspaceId, id, goals.seq FROM goals JOIN shard_workspaces ON shard_workspaces.workspace_id = goals.workspace_id
      WHERE deleted_at <= ? AND status = 'active'`, now - deletedDays * DAY))),
    withFiles: () => database.all<{ id: string }>("SELECT workspace_id AS id FROM shard_workspaces WHERE status = 'active' AND EXISTS (SELECT 1 FROM files WHERE files.workspace_id = shard_workspaces.workspace_id)").map(row => row.id),
  };
}
