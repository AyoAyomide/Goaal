// The work on tasks, and what was said about them:
//   work         one row per task that an agent started or that has a chat: status, request, checkpoint
//   claims       who is working on a task now; the key allows only one claim for each task
//   messages     one row per message, only ever added
//   goal_chats   per goal: skills and on-call list (chat-team.ts), what members sent (chat-shared.ts)
// No links to the goals table: a deleted goal keeps its chats, in case it comes back.
// Work, claims and checkpoints are never part of a goal, so sharing or exporting one can't include them.
//
// A shard has the same tables, with a workspace in front of the goal: see shard-chat-tables.ts.
import RefusedError from '../../errors/refusedError.ts';
import type { SqlDatabase, SqlRow, SqlValue } from './database.ts';
import type { ChatMessage, ChatThread } from '../chat-schema.ts';
import { hasChat, messageSchema, taskStatusSchema, validateThreads } from '../chat-schema.ts';
import { emptyTeam, parseTeam, teamContent } from '../chat-team.ts';
import type { Team } from '../chat-team.ts';
import { parseShared } from '../chat-shared.ts';
import type { SharedChats } from '../chat-shared.ts';

export const CHAT_SCHEMA = `
  CREATE TABLE work (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    status_at TEXT,
    request TEXT NOT NULL,
    context TEXT NOT NULL,
    checkpoint TEXT NOT NULL,
    agents TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id)
  ) STRICT;
  CREATE INDEX work_task ON work (task_id);

  CREATE TABLE claims (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id),
    FOREIGN KEY (goal_id, task_id) REFERENCES work (goal_id, task_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE messages (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reply_to TEXT,
    body TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, sequence),
    UNIQUE (goal_id, id),
    UNIQUE (goal_id, task_id, author_kind, author_id, request_id)
  ) STRICT;
  CREATE INDEX messages_reply ON messages (goal_id, reply_to) WHERE reply_to IS NOT NULL;

  CREATE TABLE goal_chats (
    goal_id TEXT PRIMARY KEY,
    saves INTEGER NOT NULL,
    work_changes INTEGER NOT NULL,
    message_changes INTEGER NOT NULL,
    team TEXT,
    shared TEXT
  ) STRICT;
`;

export const MAX_MESSAGES_BYTES = 64 * 1024 * 1024;
const IDS_AT_ONCE = 5000;

// The work and chats of one goal. `earlier` holds messages of tasks that have no chat here (one whose
// creation was cut off in Goaal 1.4 or older).
export interface GoalChats {
  goalId: string;
  threads: ChatThread[];
  earlier: Map<string, ChatMessage[]>;
  team: Team;
  shared: SharedChats;
  // Counts saves. The next save is refused when it is no longer this one.
  saves: number;
}

// How many messages of a goal to load: the newest `newest`, with `post` and the replies to it.
// `search` leaves only messages with all of its words.
export interface MessagePage { newest: number; post?: string; search?: string }

// Part of the messages of a goal, and what is not in them.
export interface GoalPage extends Omit<GoalChats, 'earlier'> {
  // Task -> how many messages it has in all.
  totals: Map<string, number>;
  // Message -> how many direct replies it has in all.
  replies: Map<string, number>;
  // The newest messages. The others are those of `post`, chat requests, and posts that these answer.
  found: Set<string>;
  more: boolean;
}

export interface FoundMessage { goalId: string; taskId: string; title: string; message: ChatMessage }

export interface ChatTables {
  read(goalId: string): GoalChats;
  page(goalId: string, page: MessagePage): GoalPage;
  thread(goalId: string, taskId: string): ChatThread | null;
  team(goalId: string): Team;
  shared(goalId: string): SharedChats;
  // The goals with any work or chat, also deleted ones.
  goalIds(): { goalId: string; deleted: boolean }[];
  // By the ID of a chat or a task. Of two, the one in a goal that still exists.
  find(reference: string): { goalId: string; taskId: string; deleted: boolean } | null;
  search(words: string[], limit: number, goalId?: string): FoundMessage[];
  // Saves all of it or nothing. Refused for a deleted goal, unless `intoDeleted`.
  save(chats: GoalChats, options?: { intoDeleted?: boolean; anySize?: boolean }): void;
  // Puts chats that were saved elsewhere into a goal that has none, exactly as they were, whatever their size.
  load(chats: Omit<GoalChats, 'saves'>): void;
  removeGoal(goalId: string): void;
  // Changes whenever a goal's chats are saved.
  saves(goalId: string): number;
  // How often the work and the messages of each saved goal changed.
  changes(): { goalId: string; work: number; messages: number }[];
}

// Whose chats these are, and how their database keeps them.
export interface ChatScope {
  // Columns that every question names before the goal, with their values.
  within: Record<string, string>;
  // The IDs of the goals that are not deleted. The values of `within` belong to it.
  goals: string;
  // A time in the tables, and what puts the newest message first.
  toSaved(iso: string): string | number;
  toIso(saved: string | number): string;
  order: string;
  // The most that fits in one row.
  maxRowBytes?: number;
  // Throws when these chats may not be used now.
  check?(): void;
}

const GOAAL_DB: ChatScope = { within: {}, goals: 'SELECT id FROM goals', toSaved: iso => iso, toIso: String, order: 'julianday(messages.created_at)' };

type Time = string | number;
type WorkRow = Record<'goal_id' | 'task_id' | 'id' | 'title' | 'status' | 'request' | 'context' | 'checkpoint' | 'agents', string>
  & { revision: number; created_at: Time; status_at: Time | null; claim_id: string | null; agent_id: string; heartbeat_at: Time; expires_at: Time };
type MessageRow = Record<'task_id' | 'id' | 'request_id' | 'author_kind' | 'author_id' | 'type' | 'body', string> & { created_at: Time; sequence: number; reply_to: string | null };

const WORK_COLUMNS = ['id', 'title', 'status', 'revision', 'created_at', 'status_at', 'request', 'context', 'checkpoint', 'agents'] as const;

type ToIso = ChatScope['toIso'];
const toMessage = (row: MessageRow, toIso: ToIso): ChatMessage => ({
  id: row.id, clientRequestId: row.request_id, sequence: row.sequence, author: { kind: row.author_kind as ChatMessage['author']['kind'], id: row.author_id },
  type: row.type as ChatMessage['type'], createdAt: toIso(row.created_at), replyTo: row.reply_to, body: row.body,
});

function toThread(row: WorkRow, messages: ChatMessage[], toIso: ToIso): ChatThread {
  try { return parseThread(row, messages, toIso); }
  catch (error) { throw new Error(`Could not read the work on "${row.title}" in the database: ${(error as Error).message}. Nothing was changed.`); }
}

function parseThread(row: WorkRow, messages: ChatMessage[], toIso: ToIso): ChatThread {
  const checkpoint: ChatThread['checkpoint'] = JSON.parse(row.checkpoint);
  return {
    id: row.id, goalId: row.goal_id, taskId: row.task_id, title: row.title, status: row.status as ChatThread['status'], revision: row.revision, createdAt: toIso(row.created_at),
    ...(row.status_at === null ? {} : { statusAt: toIso(row.status_at) }),
    request: JSON.parse(row.request), context: JSON.parse(row.context), checkpoint, agents: JSON.parse(row.agents),
    lease: row.claim_id === null ? null : { id: row.claim_id, agentId: row.agent_id, heartbeatAt: toIso(row.heartbeat_at), expiresAt: toIso(row.expires_at) },
    updatedAt: messages.at(-1)?.createdAt ?? checkpoint.updatedAt, messages,
  };
}

const toWorkRow = ({ goalId: _goalId, updatedAt: _updatedAt, messages: _messages, ...task }: ChatThread, toSaved: ChatScope['toSaved']): SqlRow => {
  const thread = taskStatusSchema.parse(task);
  return {
  id: thread.id, title: thread.title, status: thread.status, revision: thread.revision, created_at: toSaved(thread.createdAt), status_at: thread.statusAt === undefined ? null : toSaved(thread.statusAt),
  request: JSON.stringify(thread.request), context: JSON.stringify(thread.context), checkpoint: JSON.stringify(thread.checkpoint), agents: JSON.stringify(thread.agents),
  };
};

// Not LIKE: Cloudflare allows only 50 bytes in its pattern.
const withWords = (count: number): string => ' AND instr(lower(body), lower(?)) > 0'.repeat(count);
export const searchWords = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean).slice(0, 10);

export function createChatTables(database: SqlDatabase, { within, goals, toSaved, toIso, order, maxRowBytes = Infinity, check = () => {} }: ChatScope = GOAAL_DB): ChatTables {
  const scope = Object.values(within);
  const columns = [...Object.keys(within), 'goal_id'];
  const task = [...columns, 'task_id'].join(', ');
  const where = (names: string[]): string => names.map(name => `${name} = ?`).join(' AND ') || 'TRUE';
  // Every question starts with one of these: one goal, or all goals of the scope.
  const own = where(columns);
  const all = where(Object.keys(within));
  const work = `SELECT work.*, claims.id AS claim_id, agent_id, heartbeat_at, expires_at FROM work LEFT JOIN claims USING (${task})`;
  const marks = (count: number): string => Array(count).fill('?').join(', ');

  const message = (row: MessageRow): ChatMessage => toMessage(row, toIso);
  const goalRow = (goalId: string) => {
    check();
    return database.all<{ saves: number; team: string | null; shared: string | null }>(`SELECT saves, team, shared FROM goal_chats WHERE ${own}`, ...scope, goalId)[0];
  };
  const parts = (goalId: string) => {
    const row = goalRow(goalId);
    return { goalId, saves: row?.saves ?? 0, team: row?.team ? parseTeam(row.team) : emptyTeam(goalId), shared: parseShared(row?.shared ?? null, goalId) };
  };
  const workRows = (goalId: string): WorkRow[] => database.all<WorkRow>(`${work} WHERE ${own} ORDER BY work.rowid`, ...scope, goalId);
  const isSaved = (goalId: string): boolean => database.all(`SELECT 1 FROM (${goals}) WHERE id = ?`, ...scope, goalId).length > 0;

  // In parts: a list of many IDs can be more than fits in one value.
  function messagesById(goalId: string, ids: Iterable<string>): MessageRow[] {
    const wanted = [...ids];
    const rows: MessageRow[] = [];
    for (let at = 0; at < wanted.length; at += IDS_AT_ONCE) {
      rows.push(...database.all<MessageRow>(`SELECT * FROM messages WHERE ${own} AND id IN (SELECT value FROM json_each(?))`, ...scope, goalId, JSON.stringify(wanted.slice(at, at + IDS_AT_ONCE))));
    }
    return rows;
  }

  function checkSize(what: string, values: unknown[]): void {
    if (Buffer.byteLength(values.join('')) > maxRowBytes) throw new RefusedError(413, `${what} is too large to save: it can be ${maxRowBytes / 1024 / 1024} MB. Make it shorter.`);
  }

  const tables: ChatTables = {
    read: goalId => database.transaction('read', () => {
      const saved = parts(goalId);
      const messages = Map.groupBy(database.all<MessageRow>(`SELECT * FROM messages WHERE ${own} ORDER BY task_id, sequence`, ...scope, goalId), row => row.task_id);
      const take = (taskId: string): ChatMessage[] => {
        const list = (messages.get(taskId) ?? []).map(message);
        messages.delete(taskId);
        return list;
      };
      const threads = workRows(goalId).map(row => {
        const thread = toThread(row, [], toIso);
        return hasChat(thread) ? toThread(row, take(row.task_id), toIso) : thread;
      });
      return { ...saved, threads, earlier: new Map([...messages.keys()].map(taskId => [taskId, take(taskId)])) };
    }),
    page: (goalId, { newest, post, search }) => database.transaction('read', () => {
      const saved = parts(goalId);
      const words = searchWords(search ?? '');
      const found = new Set(database.all<{ id: string }>(`SELECT id FROM messages WHERE ${own}${withWords(words.length)}
        ORDER BY ${order} DESC, sequence DESC LIMIT ?`, ...scope, goalId, ...words, newest + 1).map(row => row.id));
      const more = found.size > newest;
      if (more) found.delete([...found].at(-1)!);
      const loaded = new Set(found);
      if (post) {
        for (const { id } of database.all<{ id: string }>(`WITH RECURSIVE thread (id) AS (
            SELECT id FROM messages WHERE ${own} AND id = ?
            UNION SELECT messages.id FROM thread JOIN messages ON ${own} AND reply_to = thread.id
          ) SELECT id FROM thread`, ...scope, goalId, post, ...scope, goalId)) loaded.add(id);
      }
      const rows = workRows(goalId);
      const page = messagesById(goalId, loaded);
      // Also the requests, which say who started each chat, and the posts that these ones answer.
      const others = new Set([...rows.map(row => (JSON.parse(row.request) as ChatThread['request']).messageId), ...page.map(row => row.reply_to)]);
      page.push(...messagesById(goalId, [...others].filter(id => id !== null && !loaded.has(id)) as string[]));
      const messages = Map.groupBy(page.sort((a, b) => a.sequence - b.sequence), row => row.task_id);
      const last = new Map(database.all<{ task_id: string; total: number; at: Time }>(`SELECT task_id, total, created_at AS at FROM
        (SELECT task_id, count(*) AS total, max(sequence) AS sequence FROM messages WHERE ${own} GROUP BY task_id) JOIN messages USING (task_id, sequence) WHERE ${own}`, ...scope, goalId, ...scope, goalId).map(row => [row.task_id, row]));
      const replies = new Map(database.all<{ id: string; count: number }>(`SELECT reply_to AS id, count(*) AS count FROM messages WHERE ${own} AND reply_to IS NOT NULL GROUP BY reply_to`, ...scope, goalId).map(row => [row.id, row.count]));
      return {
        ...saved, more, found, replies, totals: new Map([...last].map(([taskId, row]) => [taskId, row.total])),
        threads: rows.map(row => {
          const thread = toThread(row, (messages.get(row.task_id) ?? []).map(message), toIso);
          const newestRow = last.get(row.task_id);
          return newestRow ? { ...thread, updatedAt: toIso(newestRow.at) } : thread;
        }),
      };
    }),
    thread: (goalId, taskId) => database.transaction('read', () => {
      check();
      const [row] = database.all<WorkRow>(`${work} WHERE ${own} AND task_id = ?`, ...scope, goalId, taskId);
      return row ? toThread(row, database.all<MessageRow>(`SELECT * FROM messages WHERE ${own} AND task_id = ? ORDER BY sequence`, ...scope, goalId, taskId).map(message), toIso) : null;
    }),
    team: goalId => parts(goalId).team,
    shared: goalId => parts(goalId).shared,
    goalIds() {
      check();
      return database.all<{ goalId: string; deleted: number }>(`SELECT goal_id AS goalId, goal_id NOT IN (${goals}) AS deleted FROM goal_chats WHERE ${all} ORDER BY deleted, rowid`, ...scope, ...scope)
        .map(({ goalId, deleted }) => ({ goalId, deleted: Boolean(deleted) }));
    },
    find(reference) {
      check();
      const [row] = database.all<{ goalId: string; taskId: string; deleted: number }>(`SELECT goal_id AS goalId, task_id AS taskId, goal_id NOT IN (${goals}) AS deleted
        FROM work WHERE ${all} AND (id = ? OR task_id = ?) ORDER BY deleted LIMIT 1`, ...scope, ...scope, reference, reference);
      return row ? { ...row, deleted: Boolean(row.deleted) } : null;
    },
    search(words, limit, goalId) {
      check();
      return database.all<MessageRow & { goal_id: string; title: string }>(`SELECT messages.*, title FROM messages JOIN work USING (${task})
        WHERE ${goalId ? own : `${all} AND goal_id IN (${goals})`}${withWords(words.length)} ORDER BY ${order} DESC, sequence DESC LIMIT ?`,
      ...scope, ...(goalId ? [goalId] : scope), ...words, limit).map(row => ({ goalId: row.goal_id, taskId: row.task_id, title: row.title, message: message(row) }));
    },
    save({ goalId, threads, earlier, team, shared, saves }, { intoDeleted = false, anySize = false } = {}) {
      validateThreads(threads);
      database.transaction('write', () => {
        const saved = parts(goalId);
        if (saved.saves !== saves) throw new Error('This chat was changed by another Goaal process. Read it again before you change it.');
        if (!intoDeleted && !isSaved(goalId)) throw new Error('This goal was deleted. Its chats are kept but can no longer be changed.');
        const oldWork = new Map(workRows(goalId).map(row => [row.task_id, row]));
        const counts = new Map(database.all<{ task_id: string; count: number }>(`SELECT task_id, count(*) AS count FROM messages WHERE ${own} GROUP BY task_id`, ...scope, goalId).map(row => [row.task_id, row.count]));
        let workChanged = false;
        let messagesChanged = false;
        const addMessages = (taskId: string, messages: ChatMessage[]): void => {
          for (const added of messages.slice(counts.get(taskId) ?? 0)) {
            const { sequence, id, clientRequestId, author, type, createdAt, replyTo, body } = messageSchema.parse(added);
            database.run(`INSERT INTO messages (${task}, sequence, id, request_id, author_kind, author_id, type, created_at, reply_to, body) VALUES (${marks(columns.length + 10)})`,
              ...scope, goalId, taskId, sequence, id, clientRequestId, author.kind, author.id, type, toSaved(createdAt), replyTo, body);
            messagesChanged = true;
          }
        };
        for (const thread of threads) {
          const row = toWorkRow(thread, toSaved);
          const old = oldWork.get(thread.taskId);
          if (!old || WORK_COLUMNS.some(column => old[column] !== row[column])) {
            workChanged = true;
            if (!anySize) checkSize(`The work on "${thread.title.slice(0, 100)}"`, Object.values(row));
            database.run(`INSERT INTO work (${task}, ${WORK_COLUMNS.join(', ')}) VALUES (${marks(columns.length + 1 + WORK_COLUMNS.length)})
              ON CONFLICT (${task}) DO UPDATE SET ${WORK_COLUMNS.map(column => `${column} = excluded.${column}`).join(', ')}`, ...scope, goalId, thread.taskId, ...WORK_COLUMNS.map(column => row[column]));
          }
          const { lease } = thread;
          if (old?.claim_id && old.claim_id !== lease?.id) {
            workChanged = true;
            database.run(`DELETE FROM claims WHERE ${own} AND task_id = ?`, ...scope, goalId, thread.taskId);
          }
          if (lease) {
            const [heartbeat, expires] = [toSaved(lease.heartbeatAt), toSaved(lease.expiresAt)];
            // A plain INSERT: a second claim on the same task fails.
            if (old?.claim_id !== lease.id) {
              workChanged = true;
              database.run(`INSERT INTO claims (${task}, id, agent_id, heartbeat_at, expires_at) VALUES (${marks(columns.length + 5)})`, ...scope, goalId, thread.taskId, lease.id, lease.agentId, heartbeat, expires);
            } else if (old.expires_at !== expires || old.heartbeat_at !== heartbeat) {
              workChanged = true;
              database.run(`UPDATE claims SET heartbeat_at = ?, expires_at = ? WHERE ${own} AND task_id = ?`, heartbeat, expires, ...scope, goalId, thread.taskId);
            }
          }
          addMessages(thread.taskId, thread.messages);
        }
        for (const [taskId, messages] of earlier) if (!threads.some(thread => thread.taskId === taskId)) addMessages(taskId, messages);
        if (messagesChanged) {
          const [{ bytes }] = database.all<{ bytes: number }>(`SELECT coalesce(sum(length(CAST(body AS BLOB))), 0) AS bytes FROM messages WHERE ${own}`, ...scope, goalId);
          if (bytes > MAX_MESSAGES_BYTES) throw new Error('This goal has more than 64 MB of chat messages, which is the most it can hold. Start a new goal for new chats.');
        }
        const teamChanged = teamContent(team) !== teamContent(saved.team);
        const sharedChanged = JSON.stringify(shared) !== JSON.stringify(saved.shared);
        if (!workChanged && !messagesChanged && !teamChanged && !sharedChanged) return;
        if (teamChanged) team.revision++;
        if (sharedChanged) shared.revision++;
        const values: SqlValue[] = [JSON.stringify(team), JSON.stringify(shared), Number(workChanged), Number(messagesChanged)];
        if (!anySize) checkSize('The list of agents and needed skills of this goal', values);
        if (goalRow(goalId)) database.run(`UPDATE goal_chats SET saves = saves + 1, team = ?, shared = ?, work_changes = work_changes + ?, message_changes = message_changes + ? WHERE ${own}`, ...values, ...scope, goalId);
        else database.run(`INSERT INTO goal_chats (saves, team, shared, work_changes, message_changes, ${columns.join(', ')}) VALUES (1, ${marks(values.length + columns.length)})`, ...values, ...scope, goalId);
      });
    },
    load(chats) {
      const { goalId } = chats;
      const [team, shared] = [JSON.stringify(chats.team), JSON.stringify(chats.shared)];
      database.transaction('write', () => {
        // A save counts a change of these two, so it gets a copy, and they are put back as they were.
        tables.save({ ...structuredClone(chats), saves: 0 }, { intoDeleted: true, anySize: true });
        if (goalRow(goalId)) database.run(`UPDATE goal_chats SET team = ?, shared = ? WHERE ${own}`, team, shared, ...scope, goalId);
        else database.run(`INSERT INTO goal_chats (saves, team, shared, work_changes, message_changes, ${columns.join(', ')}) VALUES (1, ?, ?, 0, 0, ${marks(columns.length)})`, team, shared, ...scope, goalId);
      });
    },
    removeGoal(goalId) {
      for (const table of ['work', 'messages', 'goal_chats']) database.run(`DELETE FROM ${table} WHERE ${own}`, ...scope, goalId);
    },
    saves: goalId => goalRow(goalId)?.saves ?? 0,
    changes: () => database.all<{ goalId: string; work: number; messages: number }>(`SELECT goal_id AS goalId, work_changes AS work, message_changes AS messages FROM goal_chats WHERE ${all} AND goal_id IN (${goals})`, ...scope, ...scope).map(row => ({ ...row })),
  };
  return tables;
}
