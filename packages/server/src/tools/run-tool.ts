// Runs any of Goaal's tools by name: for agents (mcp.ts) and for the goaal command (commands.ts).
import type { Agents } from '../models/agents.ts';
import type { ChatRepository } from '../models/chat-repository.ts';
import { parseAgentId } from '../shared/agent-identity.ts';
import { parsePerson, personRef } from '../shared/task-people.ts';
import { fixedIdentity, hasFixedName, identify, isFor, isKnownApp, isOwnHandle, knownGroup, mayHaveHandle } from '../shared/known-agents.ts';
import type { GroupedAgent } from '../shared/known-agents.ts';
import { isShortId, movedIdNotes } from '../shared/short-ids.ts';
import { ATTACHMENT_TOOLS, callAttachmentTool } from './attachment-tools.ts';
import type { AttachmentToolOptions, FileRepository } from './attachment-tools.ts';
import { callChatTool, callGoalToolWithChats, CHAT_TOOLS } from './chat-tools.ts';
import { GOAL_TOOLS } from './goal-tools.ts';
import { checkTool, hiddenError, mayOnlyWrite, onlyIds } from './rights.ts';
import type { Rights } from './rights.ts';
import { callWorkTool, isWorkToolName, WORK_TOOLS } from './work-tools.ts';
import { touchActiveClaim } from '../models/task-work.ts';

export const TOOLS = { ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS };
// `agent`: who asks, as far as the connection shows it. Without it, an agent is taken at its word. `rights`: what the person may
// do here. Without it: everything. `session`: the same for all calls over one connection, and different for each. `isCommand`: it
// comes from the goaal command, and not over MCP. `place`: Drafts, or the workspace.
export interface ToolEnv extends AttachmentToolOptions { repository: FileRepository; chats: ChatRepository; agents?: Agents; agent?: GroupedAgent; session?: string; isCommand?: boolean; rights?: Rights; place?: { id: string; name: string } }

// The tools in which an agent says who it is.
const IDENTIFIES = new Set(['claim_task', 'goaal_chat_claim_task', 'goaal_chat_join', 'goaal_chat_on_call']);

// Gives the agent its fixed name and handle. One that already has an agent ID keeps the name in that ID.
async function withIdentity({ agents, agent }: ToolEnv, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const args = { ...input };
  const { providerHandle: provider, agentName: name, agentId, bot } = args;
  if (typeof provider !== 'string' || typeof name !== 'string') return args;
  const who = identify({ provider, name, bot: bot === true }, agent);
  const isSure = typeof bot === 'boolean';
  // Its handle does not show this group, so remember it.
  const remember = async (one: GroupedAgent): Promise<void> => { if (isSure || knownGroup(one) !== one.group) await agents?.note(one, { isSure }); };
  const before = typeof agentId === 'string' ? parseAgentId(agentId) : null;
  if (before && (!agent || mayHaveHandle(before.provider, agent))) {
    // An ID from before the update can have an older handle.
    const isSame = [who, { provider, name }].some(one => one.provider === before.provider && one.name === before.name) || isFor(before, who) || isFor(who, before);
    if (!isSame) return args;
    // An ID with only the name of the app can't show that it is a bot, so the bot gets one of its own.
    if (!(bot === true && hasFixedName(before) && who.name !== before.name)) {
      if (isSure) await remember({ ...before, group: who.group });
      return { ...args, providerHandle: before.provider, agentName: before.name };
    }
    delete args.agentId;
  }
  await remember(who);
  return { ...args, providerHandle: who.provider, agentName: who.name };
}

// `by`: who did the work, or wrote a rule. A known agent can also name another one that did it.
function withWorker({ agent }: ToolEnv, args: Record<string, unknown>): Record<string, unknown> {
  const person = typeof args.by === 'string' ? parsePerson(args.by) : null;
  if (person?.kind !== 'agent' || person.memberId) return args;
  const said = { provider: person.provider!, name: person.name };
  const namesOther = agent && isKnownApp(agent) && !isOwnHandle(said.provider, agent);
  const { provider, name } = namesOther ? fixedIdentity(said) : identify(said, agent);
  return { ...args, by: personRef({ kind: 'agent', provider, name }) };
}

// Everyone who reads a chat sees the agent IDs in it. So a connected app can't use one with the handle of another.
function requireOwnId({ agent }: ToolEnv, { authorKind, authorId, agentId }: Record<string, unknown>): void {
  if (!agent) return;
  for (const id of [authorKind === 'agent' ? authorId : undefined, agentId]) {
    const said = typeof id === 'string' ? parseAgentId(id) : null;
    if (said && !mayHaveHandle(said.provider, agent)) throw new Error('This agentId belongs to another app. Call goaal_chat_join or claim_task, and use the agentId that it returns.');
  }
}

export async function runTool(env: ToolEnv, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { rights, place } = env;
  if (rights && Object.hasOwn(TOOLS, name)) checkTool(TOOLS[name as keyof typeof TOOLS], rights);
  if (mayOnlyWrite(rights)) {
    try { return onlyIds(await run(env, name, input)); } catch (error) { throw hiddenError(error); }
  }
  const result = await run(env, name, input);
  if (name !== 'list_goals' || !place) return result;
  const access = !rights || rights.owner ? 'owner' : [rights.read && 'read', rights.write && 'write'].filter(Boolean).join(' ');
  return { workspace: { ...place, access }, ...result };
}

async function run(env: ToolEnv, name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { repository, chats, maxFileBytes, createUpload, fileFetch } = env;
  const args = IDENTIFIES.has(name) ? await withIdentity(env, input) : withWorker(env, input);
  // One that says who it is gets its ID checked with its name.
  if (!IDENTIFIES.has(name) || args.providerHandle === undefined) requireOwnId(env, args);
  if (isWorkToolName(name)) return callWorkTool(chats, name, args, env);
  if (Object.hasOwn(CHAT_TOOLS, name)) return callChatTool(chats, name, args, env.session);
  if (Object.hasOwn(ATTACHMENT_TOOLS, name)) {
    const result = await callAttachmentTool(repository, name, args, { maxFileBytes, createUpload, fileFetch });
    if (name === 'add_attachment' && typeof result.nodeId === 'string') {
      await touchActiveClaim(chats, result.nodeId, env).catch(() => {});
    }
    return result;
  }
  const result = await callGoalToolWithChats(chats, name, args, maxFileBytes) as Record<string, unknown>;
  const touched = (name === 'check_note' || name === 'set_notes') && typeof result.nodeId === 'string' ? result.nodeId
    : (name === 'add_task' || name === 'add_tasks') && typeof result.parentId === 'string' ? result.parentId : null;
  if (touched) await touchActiveClaim(chats, touched, env).catch(() => {});
  return result;
}

// Says so when an ID from an old note or message has changed. Ask before the call: it may delete the task.
export async function movedNotes({ repository, rights }: ToolEnv, values: unknown[]): Promise<string[]> {
  if (mayOnlyWrite(rights)) return [];
  const ids = values.filter(isShortId);
  return ids.length ? movedIdNotes((await repository.read()).workspace ?? { tabs: [] }, ids) : [];
}
