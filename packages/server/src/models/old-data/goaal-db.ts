// Reads goaal.db, which held everything in Goaal 1.5 to 2.0 without sign-in. Only read, to move it to the control
// and shard databases (see read-old-data.ts). One row per goal, per task and per attachment; `fields`
// and `extra` hold what the columns can't, so that a goal comes back exactly as it was saved.
import { openDatabase } from '../sqlite/database.ts';
import type { SqlDatabase, SqlRow, SqlValue } from '../sqlite/database.ts';
import type { GoalIndex } from '../sqlite/goal-tables.ts';
import type { NewVersion } from '../sqlite/version-tables.ts';
import type { ChatMessage, ChatThread } from '../chat-schema.ts';
import { parseShared } from '../chat-shared.ts';
import { emptyTeam, parseTeam } from '../chat-team.ts';
import type { Attachment, GoalNode, Tab } from '../../shared/types.ts';
import type { OldChats } from './read-old-data.ts';

const SCHEMA_VERSION = 1;

export interface OldDatabase {
  index: GoalIndex;
  tabs: Tab[];
  // Oldest first.
  versions: NewVersion[];
  chats: OldChats[];
  // Whether everything Goaal 1.4 or older kept in files is here too.
  filesMoved: boolean;
}

// Task field -> its column.
const TEXT = { title: 'title', notes: 'notes', deadline: 'deadline', assignee: 'assignee', review: 'review', shortId: 'short_id', code: 'code' };
const FLAGS = { completed: 'completed', collapsed: 'collapsed' };

function toNode(row: SqlRow, children: GoalNode[], attachments: Attachment[]): GoalNode {
  const values: Record<string, unknown> = { id: row.id, deadline: null, children, attachments };
  for (const [key, column] of Object.entries(TEXT)) values[key] = row[column];
  for (const [key, column] of Object.entries(FLAGS)) values[key] = row[column] === null ? null : Boolean(row[column]);
  values.number = row.number;
  if (row.workers !== null) values.workers = JSON.parse(row.workers as string);
  if (row.extra !== null) Object.assign(values, JSON.parse(row.extra as string));
  const fields: string[] = JSON.parse(row.fields as string);
  return Object.fromEntries(fields.map(key => [key, values[key]])) as unknown as GoalNode;
}

function toAttachment(row: SqlRow): Attachment {
  const attachment: Attachment = {
    ...JSON.parse(row.details as string),
    ...(row.sha256 === null ? {} : { sha256: row.sha256 }),
    ...(row.content === null ? {} : { content: row.content }),
  };
  // The Bun program of Goaal 1.5.0 dropped a byte order mark at the start of a text file, but saved
  // the right size: exactly those 3 bytes are missing.
  if (attachment.encoding === 'utf8' && typeof attachment.content === 'string' && Buffer.byteLength(attachment.content) === attachment.size - 3) {
    attachment.content = `\uFEFF${attachment.content}`;
  }
  return attachment;
}

function readGoals(database: SqlDatabase, path: string): { index: GoalIndex; tabs: Tab[] } {
  const [{ revision, order_changed: orderChanged }] = database.all<{ revision: number; order_changed: number }>('SELECT revision, order_changed FROM workspace');
  const goals = database.all<GoalIndex['goals'][number]>('SELECT id, changed, created, saved_at AS savedAt FROM goals ORDER BY position').map(row => ({ ...row }));
  const key = (...parts: SqlValue[]): string => parts.join('/');
  const files = Map.groupBy(database.all('SELECT * FROM attachments ORDER BY position'), row => key(row.goal_id, row.task_id));
  const tasks = Map.groupBy(database.all('SELECT * FROM tasks ORDER BY position'), row => key(row.goal_id, row.parent_id));
  const build = (row: SqlRow): GoalNode => toNode(row,
    (tasks.get(key(row.goal_id, row.id)) ?? []).map(build),
    (files.get(key(row.goal_id, row.id)) ?? []).map(toAttachment));
  const tabs = goals.map(({ id }) => {
    const root = tasks.get(key(id, null));
    if (root?.length !== 1) throw new Error(`Goal ${id} is damaged in ${path}. Restore a backup from the backups folder first.`);
    return { id, tree: build(root[0]) };
  });
  const deleted = Object.fromEntries(database.all<{ id: string; revision: number }>('SELECT id, revision FROM deleted_goals').map(row => [row.id, row.revision]));
  return { index: { revision, orderChanged, goals, deleted }, tabs };
}

type Texts<Keys extends string> = Record<Keys, string>;
type WorkRow = Texts<'goal_id' | 'task_id' | 'id' | 'title' | 'status' | 'created_at' | 'request' | 'context' | 'checkpoint' | 'agents'>
  & { revision: number; status_at: string | null; claim_id: string | null; agent_id: string; heartbeat_at: string; expires_at: string };
type MessageRow = Texts<'goal_id' | 'task_id' | 'id' | 'request_id' | 'author_kind' | 'author_id' | 'type' | 'created_at' | 'body'> & { sequence: number; reply_to: string | null };

const toMessage = (row: MessageRow): ChatMessage => ({
  id: row.id, clientRequestId: row.request_id, sequence: row.sequence, author: { kind: row.author_kind as ChatMessage['author']['kind'], id: row.author_id },
  type: row.type as ChatMessage['type'], createdAt: row.created_at, replyTo: row.reply_to, body: row.body,
});

function toThread(row: WorkRow, messages: ChatMessage[]): ChatThread {
  const checkpoint: ChatThread['checkpoint'] = JSON.parse(row.checkpoint);
  return {
    id: row.id, goalId: row.goal_id, taskId: row.task_id, title: row.title, status: row.status as ChatThread['status'], revision: row.revision, createdAt: row.created_at,
    ...(row.status_at === null ? {} : { statusAt: row.status_at }),
    request: JSON.parse(row.request), context: JSON.parse(row.context), checkpoint, agents: JSON.parse(row.agents),
    lease: row.claim_id === null ? null : { id: row.claim_id, agentId: row.agent_id, heartbeatAt: row.heartbeat_at, expiresAt: row.expires_at },
    updatedAt: messages.at(-1)?.createdAt ?? checkpoint.updatedAt, messages,
  };
}

function readChats(database: SqlDatabase): OldChats[] {
  const parts = new Map(database.all<{ goal_id: string; team: string | null; shared: string | null }>('SELECT goal_id, team, shared FROM goal_chats ORDER BY rowid').map(row => [row.goal_id, row]));
  const work = Map.groupBy(database.all<WorkRow>(`SELECT work.*, claims.id AS claim_id, agent_id, heartbeat_at, expires_at
    FROM work LEFT JOIN claims USING (goal_id, task_id) ORDER BY work.rowid`), row => row.goal_id);
  const said = Map.groupBy(database.all<MessageRow>('SELECT * FROM messages ORDER BY goal_id, task_id, sequence'), row => row.goal_id);
  return [...new Set([...parts.keys(), ...work.keys(), ...said.keys()])].map(goalId => {
    const row = parts.get(goalId);
    // What is left has no work: messages of a chat whose creation was cut off in Goaal 1.4 or older.
    const earlier = new Map([...Map.groupBy(said.get(goalId) ?? [], message => message.task_id)].map(([taskId, list]) => [taskId, list.map(toMessage)]));
    const threads = (work.get(goalId) ?? []).map(task => {
      const messages = earlier.get(task.task_id) ?? [];
      earlier.delete(task.task_id);
      return toThread(task, messages);
    });
    return { goalId, threads, earlier, team: row?.team ? parseTeam(row.team) : emptyTeam(goalId), shared: parseShared(row?.shared ?? null, goalId) };
  });
}

type VersionRow = Texts<'goal_id' | 'id' | 'title' | 'saved_at' | 'images'> & { tasks: number; goal: Uint8Array };
const readVersions = (database: SqlDatabase): NewVersion[] =>
  database.all<VersionRow>('SELECT * FROM versions ORDER BY saved_at, number').map(row => ({
    goalId: row.goal_id, id: row.id, title: row.title, savedAt: row.saved_at, tasks: row.tasks, images: JSON.parse(row.images) as string[], goal: row.goal,
  }));

// Null: an empty file, from a start that was cut off.
export function readGoaalDatabase(path: string): OldDatabase | null {
  const database = openDatabase(path);
  try {
    const [{ user_version: version }] = database.all<{ user_version: number }>('PRAGMA user_version');
    if (version > SCHEMA_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
    if (!version) return null;
    return database.transaction('read', () => ({
      ...readGoals(database, path), versions: readVersions(database), chats: readChats(database),
      filesMoved: database.all<{ files_moved: number }>('SELECT files_moved FROM workspace')[0].files_moved === 1,
    }));
  } finally { database.close(); }
}

// A complete copy, also of what is still in the database's log.
export function copyGoaalDatabase(from: string, to: string): void {
  const database = openDatabase(from);
  try { database.run('VACUUM INTO ?', to); }
  finally { database.close(); }
}
