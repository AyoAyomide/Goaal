// Who an agent is in Goaal chats: the provider handle of the AI it runs on, and its own name.
// An agent gives both when it claims a task. Goaal joins them into the agent ID stored with
// every message, plus a random part so two sessions of one agent stay apart: claude:max:1f9c04ab
// Shared by the chat tools (which build it) and the web app (which shows it).
export const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const AGENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

export interface AgentIdentity { provider: string; name: string }

export const agentSessionId = ({ provider, name }: AgentIdentity, session: string): string => `${provider}:${name}:${session}`;

// Null for IDs from before this template, which agents chose freely.
export function parseAgentId(id: string): AgentIdentity | null {
  const [provider, name, session, ...rest] = id.split(':');
  return session && !rest.length && PROVIDER_PATTERN.test(provider) && AGENT_NAME_PATTERN.test(name) ? { provider, name } : null;
}
