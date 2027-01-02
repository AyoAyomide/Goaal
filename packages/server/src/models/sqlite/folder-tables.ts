// The folders of the workspaces in a shard, and which goals are in them: shared/folders.ts says what they can be.
// They do not count in size-tables.ts, because GOAAL_MAX_FOLDERS limits them.
import type { Folder } from '../../shared/types.ts';
import type { SqlDatabase } from './database.ts';

// Newer than the other tables, so a database from before gets them when it is opened.
export const FOLDER_SCHEMA = `
  CREATE TABLE IF NOT EXISTS folders (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (workspace_id, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS goal_folders (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    folder_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, goal_id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, folder_id) REFERENCES folders (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS goal_folders_folder ON goal_folders (workspace_id, folder_id);
`;

// Only for inside a transaction. `places`: goal ID -> folder ID.
export interface FolderTables {
  read(): { folders: Folder[]; places: Map<string, string> };
  // After the goals are saved. Writes only what differs.
  save(folders: Folder[], places: Map<string, string>): void;
}

export function createFolderTables(database: SqlDatabase, workspaceId: string): FolderTables {
  const read = () => ({
    folders: database.all<{ id: string; name: string }>('SELECT id, name FROM folders WHERE workspace_id = ? ORDER BY position', workspaceId).map(({ id, name }) => ({ id, name })),
    places: new Map(database.all<{ goal: string; folder: string }>('SELECT goal_id AS goal, folder_id AS folder FROM goal_folders WHERE workspace_id = ?', workspaceId).map(row => [row.goal, row.folder])),
  });
  return {
    read,
    save(folders, places) {
      const saved = read();
      const names = new Map(saved.folders.map(({ id, name }, position) => [id, `${position} ${name}`]));
      folders.forEach(({ id, name }, position) => {
        if (names.get(id) !== `${position} ${name}`) {
          database.run(`INSERT INTO folders (workspace_id, id, position, name) VALUES (?, ?, ?, ?)
            ON CONFLICT (workspace_id, id) DO UPDATE SET position = excluded.position, name = excluded.name`, workspaceId, id, position, name);
        }
        names.delete(id);
      });
      for (const [goal, folder] of places) {
        if (saved.places.get(goal) !== folder) database.run('INSERT INTO goal_folders (workspace_id, goal_id, folder_id) VALUES (?, ?, ?) ON CONFLICT (workspace_id, goal_id) DO UPDATE SET folder_id = excluded.folder_id', workspaceId, goal, folder);
      }
      for (const goal of saved.places.keys()) if (!places.has(goal)) database.run('DELETE FROM goal_folders WHERE workspace_id = ? AND goal_id = ?', workspaceId, goal);
      for (const id of names.keys()) database.run('DELETE FROM folders WHERE workspace_id = ? AND id = ?', workspaceId, id);
    },
  };
}
