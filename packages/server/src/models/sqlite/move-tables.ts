// What a shard does while a workspace moves to another shard. models/gateway.ts says when.
//
// Each try to move has a number from the control database, `run`, and a later try has a higher one. Both
// shards keep the highest that they saw, and do nothing for a lower one. So a try that was given up, but still
// runs somewhere, can't harm a later one, or the goals once they are in use again.
import { createHash } from 'node:crypto';
import type { GoalNode } from '../../shared/types.ts';
import type { SqlDatabase, SqlValue } from './database.ts';
import { tasksOf } from './shard-tables.ts';

// Cloudflare sends at most 32 MB from one database to another, and a value can be 2 MB.
const PAGE_BYTES = 4 * 1024 * 1024;
const PAGE_ROWS = 1000;

type Value = SqlValue | Uint8Array;
export interface PagePlace { table: string; after: SqlValue[] }
export interface RowPage { table: string; rows: Value[][]; next: PagePlace | null }
export interface PageCheck { table: string; count: number; hash: string; next: PagePlace | null }

export interface MoveTables {
  // Each answers false when the workspace is not here, or a later try has it.
  // Nobody can use the workspace from now on.
  holdWorkspace(workspaceId: string, run: number): boolean;
  // Makes an empty place for the copy. Removes what an earlier try left.
  receiveWorkspace(workspaceId: string, run: number): boolean;
  writeRows(workspaceId: string, run: number, table: string, rows: Value[][]): boolean;
  // Makes the text search for the copied goals, a few at a time. `next`: where to go on.
  fillSearch(workspaceId: string, run: number, after: string): { next: string | null } | null;
  openWorkspace(workspaceId: string, run: number): boolean;
  // Removes everything of the workspace here.
  dropWorkspace(workspaceId: string, run: number): void;

  // The rows of a workspace, table by table. A check of the copy gives the same as one of the original.
  readRows(workspaceId: string, from: PagePlace | null): RowPage;
  checkRows(workspaceId: string, from: PagePlace | null): PageCheck;
}

interface Table {
  name: string;
  // Without the workspace ID, and without what differs between two shards or is counted there again.
  columns: string[];
  // What puts the rows of one workspace in order.
  key: string[];
}

// Every table with a workspace_id, each one after the tables that it refers to.
function findTables(database: SqlDatabase): Table[] {
  const names = database.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%workspace_id%' ORDER BY name").map(({ name }) => name);
  const found = new Map<string, Table>();
  const add = (name: string): void => {
    if (found.has(name) || !names.includes(name)) return;
    for (const { table } of database.all<{ table: string }>(`PRAGMA foreign_key_list(${name})`)) if (table !== name) add(table);
    const all = database.all<{ name: string; type: string; pk: number }>(`PRAGMA table_info(${name})`);
    const key = all.filter(({ pk }) => pk).sort((a, b) => a.pk - b.pk);
    // A number that this database gave the row. The copy gets a new one, in the same order.
    const ownNumber = key.length === 1 && key[0]!.type === 'INTEGER' ? key[0]!.name : null;
    const skipped = ['workspace_id', ownNumber, ...(name === 'shard_workspaces' ? ['status', 'move_run', 'data_bytes'] : [])];
    found.set(name, { name, columns: all.map(column => column.name).filter(column => !skipped.includes(column)), key: key.map(column => column.name).filter(column => column !== 'workspace_id') });
  };
  names.forEach(add);
  return [...found.values()];
}

function hashOf(rows: Value[][]): string {
  const hash = createHash('sha256');
  for (const value of rows.flat()) {
    const bytes = value instanceof Uint8Array ? value : Buffer.from(JSON.stringify(value));
    hash.update(`${value instanceof Uint8Array ? 'bytes' : 'value'} ${bytes.byteLength} `).update(bytes);
  }
  return hash.digest('hex');
}

export function createMoveTables(database: SqlDatabase): MoveTables {
  const tables = findTables(database);
  const list = (names: string[]): string => names.join(', ');
  const marks = (count: number): string => Array(count).fill('?').join(', ');
  const has = (workspaceId: string, run: number): boolean =>
    database.all("SELECT 1 FROM shard_workspaces WHERE workspace_id = ? AND status = 'moving' AND move_run = ?", workspaceId, run).length > 0;

  function clear(workspaceId: string): void {
    for (const { name } of tables.toReversed()) database.run(`DELETE FROM ${name} WHERE workspace_id = ?`, workspaceId);
  }

  function readRows(workspaceId: string, from: PagePlace | null): RowPage {
    const index = from ? tables.findIndex(({ name }) => name === from.table) : 0;
    const { name, columns, key } = tables[index]!;
    const following = tables[index + 1];
    const nextTable = following ? { table: following.name, after: [] } : null;
    const all = `SELECT ${list(columns)} FROM ${name} WHERE workspace_id = ?`;
    const read = (sql: string, ...values: SqlValue[]): Value[][] => database.all<Record<string, Value>>(sql, workspaceId, ...values).map(row => columns.map(column => row[column]!));
    if (!key.length) return { table: name, rows: read(all), next: nextTable };

    // First only the sizes, to see how many rows fit.
    const after = from?.after ?? [];
    const isAfter = after.length ? ` AND (${list(key)}) > (${marks(key.length)})` : '';
    const size = columns.map(column => `coalesce(octet_length(${column}), 0)`).join(' + ') || '0';
    const sizes = database.all(`SELECT ${list(key)}, ${size} AS page_bytes FROM ${name} WHERE workspace_id = ?${isAfter} ORDER BY ${list(key)} LIMIT ${PAGE_ROWS}`, workspaceId, ...after);
    let [count, bytes] = [0, 0];
    while (count < sizes.length && (!count || bytes + Number(sizes[count]!.page_bytes) <= PAGE_BYTES)) bytes += Number(sizes[count++]!.page_bytes);
    if (!count) return { table: name, rows: [], next: nextTable };
    const last = key.map(column => sizes[count - 1]![column]!);
    return {
      table: name,
      rows: read(`${all}${isAfter} AND (${list(key)}) <= (${marks(key.length)}) ORDER BY ${list(key)}`, ...after, ...last),
      next: count < sizes.length || count === PAGE_ROWS ? { table: name, after: last } : nextTable,
    };
  }

  return {
    holdWorkspace: (workspaceId, run) => database.transaction('write', () => {
      database.run("UPDATE shard_workspaces SET status = 'moving', move_run = ? WHERE workspace_id = ? AND status IN ('active', 'moving') AND move_run < ?", run, workspaceId, run);
      return has(workspaceId, run);
    }),
    receiveWorkspace: (workspaceId, run) => database.transaction('write', () => {
      if (database.all('SELECT 1 FROM shard_workspaces WHERE workspace_id = ? AND move_run >= ?', workspaceId, run).length) return false;
      clear(workspaceId);
      database.run("INSERT INTO shard_workspaces (workspace_id, status, move_run) VALUES (?, 'moving', ?)", workspaceId, run);
      return true;
    }),
    writeRows: (workspaceId, run, table, rows) => database.transaction('write', () => {
      const { name, columns } = tables.find(({ name }) => name === table)!;
      if (!has(workspaceId, run)) return false;
      const sql = name === 'shard_workspaces'
        ? `UPDATE ${name} SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE workspace_id = ?`
        : `INSERT INTO ${name} (${list([...columns, 'workspace_id'])}) VALUES (${marks(columns.length + 1)})`;
      for (const row of rows) database.run(sql, ...row, workspaceId);
      return true;
    }),
    fillSearch: (workspaceId, run, after) => database.transaction('write', () => {
      if (!has(workspaceId, run)) return null;
      const goals = database.all<{ id: string; bytes: number }>('SELECT id, octet_length(data) AS bytes FROM goals WHERE workspace_id = ? AND id > ? AND deleted_at IS NULL ORDER BY id', workspaceId, after);
      let bytes = 0;
      for (const goal of goals) {
        if (bytes && bytes + goal.bytes > PAGE_BYTES) return { next: after };
        bytes += goal.bytes;
        after = goal.id;
        const [{ data }] = database.all<{ data: string }>('SELECT data FROM goals WHERE workspace_id = ? AND id = ?', workspaceId, goal.id);
        const tasks = tasksOf(JSON.parse(data) as GoalNode);
        for (const { row_id: row, id } of database.all<{ row_id: number; id: string }>('SELECT row_id, id FROM tasks WHERE workspace_id = ? AND goal_id = ?', workspaceId, goal.id)) {
          const { title = '', notes = '' } = tasks.get(id) ?? {};
          database.run('INSERT INTO task_search (rowid, workspace, title, notes) VALUES (?, ?, ?, ?)', row, workspaceId, title, notes);
        }
      }
      return { next: null };
    }),
    openWorkspace: (workspaceId, run) => database.transaction('write', () => {
      if (!has(workspaceId, run)) return false;
      database.run("UPDATE shard_workspaces SET status = 'active' WHERE workspace_id = ?", workspaceId);
      return true;
    }),
    dropWorkspace: (workspaceId, run) => database.transaction('write', () => {
      if (database.all('SELECT 1 FROM shard_workspaces WHERE workspace_id = ? AND move_run <= ?', workspaceId, run).length) clear(workspaceId);
    }),
    readRows: (workspaceId, from) => database.transaction('read', () => readRows(workspaceId, from)),
    checkRows(workspaceId, from) {
      const { table, rows, next } = database.transaction('read', () => readRows(workspaceId, from));
      return { table, count: rows.length, hash: hashOf(rows), next };
    },
  };
}
