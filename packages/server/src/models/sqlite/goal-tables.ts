// What a database of goals gives and takes: see shard-tables.ts, and old-data/ for older ones.
import type { Folder, GoalVersion, Tab } from '../../shared/types.ts';

// The revisions that last changed and created a goal, and when it was last saved.
export interface GoalEntry { id: string; changed: number; created: number; savedAt: string }

// The order of the goals, their folders, and the revisions used to merge saves made at the same time.
export interface GoalIndex {
  revision: number;
  orderChanged: number;
  goals: GoalEntry[];
  // Deleted goal ID -> the revision that deleted it.
  deleted: Record<string, number>;
  // Deletions up to this revision may be missing from `deleted`.
  oldest?: number;
  // The folders, and goal ID -> its folder. Both or none: goals from an older Goaal have none.
  folders?: Folder[];
  places?: Map<string, string>;
}

export interface GoalTables {
  read(): GoalIndex & { tabs: Tab[] };
  // Saves the index and the goals that changed, or nothing at all. Goals missing from the index
  // are removed. Refused when the saved revision is no longer `expected`. Every save needs a higher
  // revision: with the same one, another process could not tell that its copy is old.
  // `also` runs in the same step.
  save(expected: number, index: GoalIndex, changed: Tab[], also?: () => void): void;
}

// An earlier version of a goal. The goal itself is compressed JSON.
export interface NewVersion extends GoalVersion { goalId: string; images: string[]; goal: Uint8Array }

export interface VersionTables {
  // Newest first.
  list(goalId: string): GoalVersion[];
  // `goal` is null when it is in the file already: see models/history.ts.
  read(goalId: string, id: string): { file: string; goal: Uint8Array | null } | null;
  // Adds a version and removes the oldest ones over `kept`, and over what the history can store. One that is there
  // already is left alone.
  add(version: NewVersion, kept: number): void;
}
