// The AI agents of the workspaces in a shard: who connected with a key or on the user's computer, and in which group
// each agent is. Apps that people allowed themselves, such as ChatGPT, are in app-tables.ts too. Those stay in Members
// until someone removes them, so here `connected` is 0 for them.
import type { AgentGroup, GroupedAgent } from '../../shared/known-agents.ts';
import type { SqlDatabase } from './database.ts';

const HOUR = 60 * 60 * 1000;

// Newer than the other tables, as in share-tables.ts. `kind`: the group.
export const AGENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS agents (
    workspace_id TEXT NOT NULL REFERENCES shard_workspaces (workspace_id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    connected INTEGER NOT NULL,
    used_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, provider, name)
  ) STRICT;
`;

export interface SavedAgent extends GroupedAgent { connected: boolean; usedAt: number }
export interface AgentTables {
  // Keeps at most `max`: the ones that were used longest ago go first. Only with `isSure` a bot can become something else.
  note(agent: GroupedAgent & { connected: boolean; isSure: boolean }, max: number): void;
  list(): SavedAgent[];
  // The key of the agents ended. Their groups stay.
  disconnect(): void;
}

// `check` throws when this shard does not hold the workspace, or when it is being moved.
export const createAgentTables = (database: SqlDatabase, workspaceId: string, check: () => void): AgentTables => ({
  note({ provider, name, group: said, connected, isSure }, max) {
    const now = Date.now();
    const [saved] = database.all<{ kind: string; connected: number; usedAt: number }>('SELECT kind, connected, used_at AS usedAt FROM agents WHERE workspace_id = ? AND provider = ? AND name = ?', workspaceId, provider, name);
    const group = saved?.kind === 'bots' && !isSure ? 'bots' : said;
    // Not at each request: every write costs time and money.
    if (saved && saved.kind === group && (saved.connected || !connected) && saved.usedAt > now - HOUR) return;
    database.transaction('write', () => {
      check();
      database.run(`INSERT INTO agents (workspace_id, provider, name, kind, connected, used_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (workspace_id, provider, name) DO UPDATE SET kind = excluded.kind, connected = MAX(connected, excluded.connected), used_at = excluded.used_at`, workspaceId, provider, name, group, connected ? 1 : 0, now);
      database.run('DELETE FROM agents WHERE workspace_id = ? AND (provider, name) IN (SELECT provider, name FROM agents WHERE workspace_id = ? ORDER BY used_at DESC, provider, name LIMIT -1 OFFSET ?)', workspaceId, workspaceId, max);
    });
  },
  list: () => database.all<{ provider: string; name: string; kind: AgentGroup; connected: number; usedAt: number }>('SELECT provider, name, kind, connected, used_at AS usedAt FROM agents WHERE workspace_id = ? ORDER BY name, provider', workspaceId)
    .map(({ kind, connected, ...agent }) => ({ ...agent, group: kind, connected: connected === 1 })),
  disconnect: () => database.transaction('write', () => {
    check();
    database.run('UPDATE agents SET connected = 0 WHERE workspace_id = ?', workspaceId);
  }),
});
