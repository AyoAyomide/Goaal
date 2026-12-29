// The AI agents that Goaal has seen in one workspace, for Members. See shared/known-agents.ts and sqlite/agent-tables.ts.
import type { AgentLimits } from '../config.ts';
import type { GroupedAgent } from '../shared/known-agents.ts';
import type { SeenAgent } from '../shared/types.ts';
import type { AgentTables } from './sqlite/agent-tables.ts';

const DAY = 24 * 60 * 60 * 1000;

export interface Agents {
  // An agent used Goaal. `connected`: with the user's key, or on their computer. `isSure`: it said itself whether it is a
  // bot. Without that, one that said so before stays a bot.
  note(agent: GroupedAgent, how?: { connected?: boolean; isSure?: boolean }): Promise<void>;
  list(): Promise<SeenAgent[]>;
}

export const createAgents = (tables: AgentTables, { days, max }: AgentLimits): Agents => ({
  note: async (agent, { connected = false, isSure = false } = {}) => tables.note({ ...agent, connected, isSure }, max),
  list: async () => tables.list().map(({ usedAt, connected, ...agent }) => ({ ...agent, connected: connected && usedAt > Date.now() - days * DAY })),
});
