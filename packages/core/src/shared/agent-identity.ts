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

// Messages from other members of a shared goal are stored with this author ID, so they can never
// pass as yours: member/<member ID>/<agent ID, or nothing for a person>. The chat tools refuse
// it for messages written on this computer.
export const MEMBER_PREFIX = 'member/';

export const memberAuthorId = (memberId: string, agentId = ''): string => `${MEMBER_PREFIX}${memberId}/${agentId}`;

export function parseMemberAuthor(id: string): { memberId: string; agentId: string } | null {
  if (!id.startsWith(MEMBER_PREFIX)) return null;
  const rest = id.slice(MEMBER_PREFIX.length);
  const slash = rest.indexOf('/');
  return slash < 0 ? { memberId: rest, agentId: '' } : { memberId: rest.slice(0, slash), agentId: rest.slice(slash + 1) };
}
