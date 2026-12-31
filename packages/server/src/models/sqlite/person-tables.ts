// The skills and the on-call list of the agents of each person in a workspace, for one goal. Those of its owner are with
// the chats, as in Drafts: see chat-tables.ts.
import { emptyTeam, parseTeam } from '../chat-team.ts';
import type { Team } from '../chat-team.ts';
import type { PersonTeams } from '../person-view.ts';
import type { SqlDatabase } from './database.ts';

// Newer than the other tables, so a database from before gets them when it is opened. They do not count in size-tables.ts:
// chat-team.ts limits what is in one, and GOAAL_MAX_PEOPLE how many there are.
export const PERSON_SCHEMA = `
  CREATE TABLE IF NOT EXISTS person_teams (
    workspace_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    team TEXT NOT NULL,
    PRIMARY KEY (workspace_id, goal_id, person_id),
    FOREIGN KEY (workspace_id, goal_id) REFERENCES goals (workspace_id, id) ON DELETE CASCADE
  ) STRICT;
`;

// `check` throws when this shard does not hold the workspace, or when it is being moved.
export const createPersonTables = (database: SqlDatabase, workspaceId: string, check: () => void): PersonTeams => ({
  read(goalId, personId): Team {
    check();
    const [row] = database.all<{ team: string }>('SELECT team FROM person_teams WHERE workspace_id = ? AND goal_id = ? AND person_id = ?', workspaceId, goalId, personId);
    return row ? parseTeam(row.team) : emptyTeam(goalId);
  },
  save: (goalId, personId, team) => database.transaction('write', () => {
    check();
    database.run('INSERT INTO person_teams (workspace_id, goal_id, person_id, team) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, goal_id, person_id) DO UPDATE SET team = excluded.team', workspaceId, goalId, personId, JSON.stringify(team));
  }),
});
