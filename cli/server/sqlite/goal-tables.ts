// Goals and tasks in SQLite: one row per goal, per task and per attachment, so that a small
// edit writes a few rows and not the whole goal. A goal comes back exactly as it was saved,
// also fields this version of Goaal doesn't know.
import { openDatabase } from './database.ts';
import type { SqlDatabase, SqlRow, SqlValue } from './database.ts';
import type { Attachment, GoalNode, Tab } from '../../../app/src/types.ts';

export const SCHEMA_VERSION = 1;

// The goal itself is the task with no parent. `code` is set on it only, and `number` on the
// others: together they make `short_id`, such as gl_kfm40.
// `absent` and `extra` keep what the columns can't: see toRow().
const SCHEMA = `
  CREATE TABLE workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    order_changed INTEGER NOT NULL
  ) STRICT;
  INSERT INTO workspace VALUES (1, 0, 0);

  CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    created INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE deleted_goals (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE tasks (
    goal_id TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    parent_id TEXT,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    completed INTEGER,
    collapsed INTEGER,
    notes TEXT,
    deadline TEXT,
    assignee TEXT,
    review TEXT,
    short_id TEXT,
    code TEXT,
    number INTEGER,
    workers TEXT,
    absent TEXT,
    extra TEXT,
    PRIMARY KEY (goal_id, id),
    FOREIGN KEY (goal_id, parent_id) REFERENCES tasks (goal_id, id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT;
  CREATE INDEX tasks_parent ON tasks (goal_id, parent_id, position);
  CREATE INDEX tasks_short_id ON tasks (short_id) WHERE short_id IS NOT NULL;
  CREATE INDEX tasks_assignee ON tasks (assignee) WHERE assignee IS NOT NULL;

  CREATE TABLE attachments (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    sha256 TEXT,
    content TEXT,
    details TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, position),
    FOREIGN KEY (goal_id, task_id) REFERENCES tasks (goal_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX attachments_sha256 ON attachments (sha256) WHERE sha256 IS NOT NULL;
`;

// The revisions that last changed and created a goal.
export interface GoalEntry { id: string; changed: number; created: number }

// The order of the goals, and the revisions used to merge saves made at the same time.
export interface GoalIndex {
  revision: number;
  orderChanged: number;
  goals: GoalEntry[];
  // Deleted goal ID -> the revision that deleted it.
  deleted: Record<string, number>;
}

export interface GoalTables {
  read(): GoalIndex & { tabs: Tab[] };
  // Saves the index and the goals that changed, or nothing at all. Goals missing from the index
  // are removed. Refused when the saved revision is no longer `expected`. Every save needs a higher
  // revision: with the same one, another process could not tell that its copy is old.
  save(expected: number, index: GoalIndex, changed: Tab[]): void;
  close(): void;
}

// Task field -> its column.
const TEXT = { title: 'title', notes: 'notes', deadline: 'deadline', assignee: 'assignee', review: 'review', shortId: 'short_id', code: 'code' };
const FLAGS = { completed: 'completed', collapsed: 'collapsed' };
const COLUMNS = ['id', 'parent_id', 'position', ...Object.values(TEXT), ...Object.values(FLAGS), 'number', 'workers', 'absent', 'extra'] as const;
const ATTACHMENT_COLUMNS = ['task_id', 'position', 'sha256', 'content', 'details'] as const;

// SQLite text can't hold half an emoji (a title cut in the middle of one), and may stop at a zero
// character. JSON can hold both.
const isPlainText = (value: unknown): value is string => typeof value === 'string' && !/[\0\p{Surrogate}]/u.test(value);

// Values that fit their column go there. Any other goes to `extra`, which wins when reading.
// Nearly every task has a list of children and a deadline, often empty, so those are noted in
// `absent` when they are missing, and not when they are empty.
function toRow(node: GoalNode, parentId: string | null, position: number): SqlRow {
  const { id, children, attachments, ...rest } = node;
  const left: Record<string, unknown> = { ...rest };
  const row: SqlRow = { id, parent_id: parentId, position, workers: null };
  const absent = [children === undefined && 'children', left.deadline === undefined && 'deadline'].filter(Boolean);
  const take = (key: string, column: string, fits: boolean, value: () => SqlValue): void => {
    row[column] = fits ? value() : null;
    if (fits) delete left[key];
  };
  for (const [key, column] of Object.entries(TEXT)) take(key, column, isPlainText(left[key]), () => left[key] as string);
  for (const [key, column] of Object.entries(FLAGS)) take(key, column, typeof left[key] === 'boolean', () => Number(left[key]));
  take('number', 'number', Number.isSafeInteger(left.number), () => left.number as number);
  take('workers', 'workers', Array.isArray(left.workers), () => JSON.stringify(left.workers));
  row.title ??= '';
  if (left.deadline === null) delete left.deadline;
  if (attachments && !attachments.length) left.attachments = [];
  const extra = JSON.stringify(left);
  row.absent = absent.length ? absent.join() : null;
  row.extra = extra === '{}' ? null : extra;
  return row;
}

function toNode(row: SqlRow, children: GoalNode[], attachments: Attachment[] | undefined): GoalNode {
  const absent = String(row.absent ?? '').split(',');
  const node: Record<string, unknown> = { id: row.id };
  for (const [key, column] of Object.entries(TEXT)) if (row[column] !== null) node[key] = row[column];
  for (const [key, column] of Object.entries(FLAGS)) if (row[column] !== null) node[key] = Boolean(row[column]);
  if (row.number !== null) node.number = row.number;
  if (row.workers !== null) node.workers = JSON.parse(row.workers as string);
  if (row.deadline === null && !absent.includes('deadline')) node.deadline = null;
  if (attachments) node.attachments = attachments;
  if (!absent.includes('children')) node.children = children;
  return { ...node, ...(row.extra === null ? {} : JSON.parse(row.extra as string)) } as GoalNode;
}

// The text of a file is kept apart from its details, so that a list of files doesn't read it.
function toAttachmentRow(taskId: string, position: number, attachment: Attachment): SqlRow {
  const { sha256, content, ...details } = attachment;
  const row: SqlRow = { task_id: taskId, position, sha256: null, content: null };
  const left: Record<string, unknown> = details;
  if (isPlainText(sha256)) row.sha256 = sha256; else if (sha256 !== undefined) left.sha256 = sha256;
  if (isPlainText(content)) row.content = content; else if (content !== undefined) left.content = content;
  row.details = JSON.stringify(left);
  return row;
}

const toAttachment = (row: SqlRow): Attachment => ({
  ...(row.content === null ? {} : { content: row.content }),
  ...(row.sha256 === null ? {} : { sha256: row.sha256 }),
  ...JSON.parse(row.details as string),
});

const sameRow = (a: SqlRow, b: SqlRow, columns: readonly string[]): boolean => columns.every(column => a[column] === b[column]);
const listOf = (columns: readonly string[]): string => columns.join(', ');
const slots = (columns: readonly string[]): string => columns.map(() => '?').join(', ');
const updates = (columns: readonly string[]): string => columns.map(column => `${column} = excluded.${column}`).join(', ');

const SAVE_TASK = `INSERT INTO tasks (goal_id, ${listOf(COLUMNS)}) VALUES (?, ${slots(COLUMNS)})
  ON CONFLICT (goal_id, id) DO UPDATE SET ${updates(COLUMNS.slice(1))}`;
const SAVE_ATTACHMENT = `INSERT INTO attachments (goal_id, ${listOf(ATTACHMENT_COLUMNS)}) VALUES (?, ${slots(ATTACHMENT_COLUMNS)})
  ON CONFLICT (goal_id, task_id, position) DO UPDATE SET ${updates(ATTACHMENT_COLUMNS.slice(2))}`;

function prepareSchema(database: SqlDatabase): void {
  const version = (): number => database.all<{ user_version: number }>('PRAGMA user_version')[0].user_version;
  if (version() === SCHEMA_VERSION) return;
  // Two processes can start together: look again once this one holds the lock.
  database.transaction('write', () => {
    if (version() > SCHEMA_VERSION) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
    if (version() === SCHEMA_VERSION) return;
    database.exec(SCHEMA);
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

export function openGoalTables(path: string): GoalTables {
  const database = openDatabase(path);
  try { prepareSchema(database); }
  catch (error) { database.close(); throw error; }

  // Writes only the rows that differ from the saved ones.
  function saveGoal({ id: goalId, tree }: Tab): void {
    const tasks = new Map(database.all('SELECT * FROM tasks WHERE goal_id = ?', goalId).map(row => [row.id, row]));
    const attachmentKey = (row: SqlRow): string => `${row.task_id}/${row.position}`;
    const files = new Map(database.all('SELECT * FROM attachments WHERE goal_id = ?', goalId).map(row => [attachmentKey(row), row]));
    const save = (node: GoalNode, parentId: string | null, position: number): void => {
      const row = toRow(node, parentId, position);
      const old = tasks.get(row.id);
      tasks.delete(row.id);
      if (!old || !sameRow(old, row, COLUMNS)) database.run(SAVE_TASK, goalId, ...COLUMNS.map(column => row[column]));
      node.attachments?.forEach((attachment, index) => {
        const file = toAttachmentRow(node.id, index, attachment);
        const oldFile = files.get(attachmentKey(file));
        files.delete(attachmentKey(file));
        if (!oldFile || !sameRow(oldFile, file, ATTACHMENT_COLUMNS)) database.run(SAVE_ATTACHMENT, goalId, ...ATTACHMENT_COLUMNS.map(column => file[column]));
      });
      node.children?.forEach((child, index) => save(child, node.id, index));
    };
    save(tree, null, 0);
    // What is left is no longer in the goal.
    for (const file of files.values()) database.run('DELETE FROM attachments WHERE goal_id = ? AND task_id = ? AND position = ?', goalId, file.task_id, file.position);
    for (const id of tasks.keys()) database.run('DELETE FROM tasks WHERE goal_id = ? AND id = ?', goalId, id);
  }

  const readDeleted = (): Record<string, number> =>
    Object.fromEntries(database.all<{ id: string; revision: number }>('SELECT id, revision FROM deleted_goals').map(row => [row.id, row.revision]));
  const readRevision = () => database.all<{ revision: number; order_changed: number }>('SELECT revision, order_changed FROM workspace')[0];

  return {
    read: () => database.transaction('read', () => {
      const { revision, order_changed: orderChanged } = readRevision();
      const goals = database.all<GoalEntry & SqlRow>('SELECT id, changed, created FROM goals ORDER BY position').map(({ id, changed, created }) => ({ id, changed, created }));
      const key = (...parts: SqlValue[]): string => parts.join('/');
      const files = Map.groupBy(database.all('SELECT * FROM attachments ORDER BY position'), row => key(row.goal_id, row.task_id));
      const tasks = Map.groupBy(database.all('SELECT * FROM tasks ORDER BY position'), row => key(row.goal_id, row.parent_id));
      const build = (row: SqlRow): GoalNode => toNode(row,
        (tasks.get(key(row.goal_id, row.id)) ?? []).map(build),
        files.get(key(row.goal_id, row.id))?.map(toAttachment));
      const tabs = goals.map(({ id }) => {
        const root = tasks.get(key(id, null));
        if (root?.length !== 1) throw new Error(`Goal ${id} is damaged in ${path}. Restore a backup from the backups folder before saving.`);
        return { id, tree: build(root[0]) };
      });
      return { revision, orderChanged, goals, deleted: readDeleted(), tabs };
    }),
    save: (expected, index, changed) => database.transaction('write', () => {
      if (readRevision().revision !== expected) throw new Error('The goals were changed by another Goaal process. Read them again before saving.');
      if (!(index.revision > expected)) throw new Error('A save needs a higher revision than the one before.');
      const keep = new Set(index.goals.map(goal => goal.id));
      for (const { id } of database.all('SELECT id FROM goals')) if (!keep.has(id as string)) database.run('DELETE FROM goals WHERE id = ?', id);
      index.goals.forEach(({ id, changed, created }, position) => database.run(`INSERT INTO goals (id, position, changed, created) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET position = excluded.position, changed = excluded.changed, created = excluded.created
        WHERE (position, changed, created) IS NOT (excluded.position, excluded.changed, excluded.created)`, id, position, changed, created));
      changed.forEach(saveGoal);
      // One goal without tasks would make the whole workspace unreadable.
      const [empty] = database.all('SELECT id FROM goals WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE goal_id = goals.id AND parent_id IS NULL)');
      if (empty) throw new Error(`Goal ${empty.id} is new, but its tasks were not given.`);
      const deleted = readDeleted();
      for (const id of Object.keys(deleted)) if (!Object.hasOwn(index.deleted, id)) database.run('DELETE FROM deleted_goals WHERE id = ?', id);
      for (const [id, revision] of Object.entries(index.deleted)) if (deleted[id] !== revision) database.run('INSERT OR REPLACE INTO deleted_goals (id, revision) VALUES (?, ?)', id, revision);
      database.run('UPDATE workspace SET revision = ?, order_changed = ?', index.revision, index.orderChanged);
    }),
    close: () => database.close(),
  };
}
