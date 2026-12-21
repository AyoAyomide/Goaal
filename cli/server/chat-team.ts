// goals/<goal-id>/team.json: who can do what, and who is on call, for one goal's chats.
// It sits next to task-status.json and messages.jsonl, and is written under the same goal lock.
// It is a separate file so that older Goaal versions, which read the chat files strictly, still work.
//   agents   skills of agents that joined or claimed a chat (labels the agent gave itself)
//   tasks    which skills a task's next step needs, and which agent should take it
//   onCall   agents that check this goal on a schedule while the user is away
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { errorCode, writeAtomic } from './files.ts';
import { identifier, isTerminal, timestamp } from './chat-schema.ts';
import type { ChatThread } from './chat-schema.ts';
import { AGENT_NAME_PATTERN, parseAgentId, PROVIDER_PATTERN } from '../../app/src/agent-identity.ts';

export const TEAM_FILE = 'team.json';
export const TEAM_FORMAT = 'goaal-team';

// Standard skill names. Tasks can only need these; agents can also list free tags.
export const SKILLS = ['code', 'research', 'vision', 'image', 'call', 'browser', 'computer', 'writing', 'business', 'data'] as const;
export type Skill = (typeof SKILLS)[number];
export const skillSchema = z.enum(SKILLS);
const TAG_PATTERN = /^[a-z0-9][a-z0-9.+#_-]{0,31}$/;
const tagSchema = z.string().regex(TAG_PATTERN);
const MAX_TAGS = 20;

// Hard limits that make every schedule end.
export const ON_CALL_LIMITS = {
  minCheckMinutes: 5,
  defaultIntervalMinutes: 15,
  maxIntervalMinutes: 720,
  defaultHours: 8,
  maxHours: 24,
  staleAfterIntervals: 2,
  emptyChecksBeforeLeave: 6,
  maxEntriesPerGoal: 50,
  // A hand-off to a named agent is offered only to them for this long, then to any agent with
  // the needed skills, so a task never waits for someone who does not come.
  nextAgentWaitMinutes: 60,
} as const;
const MAX_PROFILES = 200;
const MAX_TASKS = 2000;
// How long an ended entry stays, so its agent learns it ended on its next check.
const KEEP_ENDED_MS = 24 * 3600_000;

const provider = z.string().regex(PROVIDER_PATTERN);
const name = z.string().regex(AGENT_NAME_PATTERN);
const skills = z.array(skillSchema).max(SKILLS.length);
const tags = z.array(tagSchema).max(MAX_TAGS);
const profileSchema = z.object({ id: identifier, provider, name, skills, tags, updatedAt: timestamp }).strict();
const taskSchema = z.object({ taskId: identifier, needs: skills, nextAgent: name.nullable(), updatedAt: timestamp }).strict();
const onCallSchema = z.object({
  agentId: identifier, provider, name, skills, tags,
  intervalMinutes: z.number().int().min(ON_CALL_LIMITS.minCheckMinutes).max(ON_CALL_LIMITS.maxIntervalMinutes),
  wakeMethod: z.string().trim().min(1).max(300).nullable(),
  // Set when the agent went on call for one task only; a user pause or cancel of it ends the entry.
  taskId: identifier.nullable(),
  startedAt: timestamp, endsAt: timestamp, lastCheckAt: timestamp.nullable(),
  emptyChecks: z.number().int().nonnegative().max(1_000_000),
}).strict();
export const teamFileSchema = z.object({
  format: z.literal(TEAM_FORMAT), version: z.literal(1), goalId: identifier,
  // Counts writes of this file, so the web app knows when to refresh.
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  agents: z.array(profileSchema).max(MAX_PROFILES),
  tasks: z.array(taskSchema).max(MAX_TASKS),
  onCall: z.array(onCallSchema).max(ON_CALL_LIMITS.maxEntriesPerGoal),
}).strict();

export type Team = z.infer<typeof teamFileSchema>;
export type AgentProfile = z.infer<typeof profileSchema>;
export type OnCallEntry = z.infer<typeof onCallSchema>;
export type TaskNeeds = z.infer<typeof taskSchema>;

export const emptyTeam = (goalId: string): Team => ({ format: TEAM_FORMAT, version: 1, goalId, revision: 0, agents: [], tasks: [], onCall: [] });

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

export async function readTeam(folder: string, goalId: string): Promise<Team> {
  const path = join(folder, TEAM_FILE);
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return emptyTeam(goalId); throw error; }
  try { return teamFileSchema.parse(JSON.parse(text)); }
  catch (error) { throw new Error(`Could not read ${path}: ${errorMessage(error)}. The file was not changed.`); }
}

// For readers: a team file that can't be read is treated as empty, so one bad file never
// blocks a goal's chats. `error` says why, so writers can refuse to replace the file.
export async function readTeamOrEmpty(folder: string, goalId: string): Promise<{ team: Team; error: Error | null }> {
  try { return { team: await readTeam(folder, goalId), error: null }; }
  catch (error) { return { team: emptyTeam(goalId), error: error instanceof Error ? error : new Error(String(error)) }; }
}

// The file's text without its revision, to see whether anything changed.
export const teamContent = (team: Team): string => JSON.stringify({ ...team, revision: 0 });

export async function writeTeam(folder: string, team: Team): Promise<void> {
  await writeAtomic(join(folder, TEAM_FILE), JSON.stringify(teamFileSchema.parse(team), null, 2) + '\n');
}

// Splits what an agent says it can do into standard skills (used for matching) and free tags.
export function splitSkills(values: string[]): { skills: Skill[]; tags: string[] } {
  const found = new Set<Skill>();
  const extra = new Set<string>();
  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    if (!value) continue;
    const skill = skillSchema.safeParse(value);
    if (skill.success) found.add(skill.data);
    else if (TAG_PATTERN.test(value)) extra.add(value);
    else throw new Error(`Invalid skill or tag: ${raw}. Use lowercase letters, digits, dots or dashes, up to 32 characters, such as unity.`);
  }
  if (extra.size > MAX_TAGS) throw new Error(`Too many tags: keep it to ${MAX_TAGS}.`);
  return { skills: SKILLS.filter(skill => found.has(skill)), tags: [...extra] };
}

// Skill list for tool inputs: the standard names plus free tags.
export const skillsInput = z.array(z.string().trim().min(1).max(32)).max(SKILLS.length + MAX_TAGS)
  .describe(`What you can do in this session. Standard skills: ${SKILLS.join(', ')}. You may add free tags, such as unity or aws; tags are shown but not used to match tasks. List only skills you can use right now.`);
export const needsInput = z.array(skillSchema).max(SKILLS.length)
  .describe(`Skills the next step needs, from: ${SKILLS.join(', ')}. Only agents with all of them can claim it.`);
export const nextAgentInput = z.string().trim().transform(value => value.replace(/^@/, '')).pipe(name);

export function upsertProfile(team: Team, profile: Omit<AgentProfile, 'updatedAt'>, time: string): void {
  const existing = team.agents.find(agent => agent.id === profile.id);
  if (existing) Object.assign(existing, profile, { updatedAt: time });
  else team.agents.push({ ...profile, updatedAt: time });
  // Profiles are labels: when the list is full, forget the oldest.
  if (team.agents.length > MAX_PROFILES) {
    team.agents.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    team.agents.length = MAX_PROFILES;
  }
}

// Saves what an agent says it can do, in its profile and in its on-call entry, so both agree.
export function rememberSkills(team: Team, profile: Omit<AgentProfile, 'updatedAt'>, time: string): void {
  upsertProfile(team, profile, time);
  const entry = team.onCall.find(item => item.agentId === profile.id);
  if (entry) Object.assign(entry, { skills: profile.skills, tags: profile.tags });
}

export const taskNeeds = (team: Team, taskId: string): TaskNeeds | undefined => team.tasks.find(task => task.taskId === taskId);

// The agent a task is still reserved for, or null once the wait for them is over.
export function reservedFor(needs: TaskNeeds | undefined, now: number): string | null {
  if (!needs?.nextAgent) return null;
  return now - Date.parse(needs.updatedAt) < ON_CALL_LIMITS.nextAgentWaitMinutes * 60_000 ? needs.nextAgent : null;
}

export function setTaskNeeds(team: Team, taskId: string, needs: Skill[], nextAgent: string | null, time: string): void {
  const existing = taskNeeds(team, taskId);
  if (existing) Object.assign(existing, { needs, nextAgent, updatedAt: time });
  else team.tasks.push({ taskId, needs, nextAgent, updatedAt: time });
}

// The skills an agent has, from what it said last.
export function agentSkills(team: Team, agentId: string): { skills: Skill[]; tags: string[] } | null {
  const entry = team.onCall.find(item => item.agentId === agentId);
  const profile = team.agents.find(item => item.id === agentId);
  const latest = [entry && { ...entry, at: entry.lastCheckAt ?? entry.startedAt }, profile && { ...profile, at: profile.updatedAt }]
    .filter(item => item !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return latest ? { skills: latest.skills, tags: latest.tags } : null;
}

export const hasEnded = (entry: OnCallEntry, now: number): boolean => Date.parse(entry.endsAt) <= now;
export const isStale = (entry: OnCallEntry, now: number): boolean =>
  now - Date.parse(entry.lastCheckAt ?? entry.startedAt) > ON_CALL_LIMITS.staleAfterIntervals * entry.intervalMinutes * 60_000;

// Needed skills that no agent in the chat, and no live on-call agent of the goal, has.
export function missingSkills(team: Team, thread: Pick<ChatThread, 'taskId' | 'status' | 'agents'>, now: number): Skill[] {
  const needs = taskNeeds(team, thread.taskId)?.needs ?? [];
  if (!needs.length || isTerminal(thread.status)) return [];
  const have = new Set<string>();
  for (const agent of thread.agents) for (const skill of agentSkills(team, agent.id)?.skills ?? []) have.add(skill);
  for (const entry of team.onCall) if (!hasEnded(entry, now) && !isStale(entry, now)) for (const skill of entry.skills) have.add(skill);
  return needs.filter(skill => !have.has(skill));
}

// Everyone who joined or claimed a chat, with what they said they can do.
export function chatAgents(team: Team, thread: Pick<ChatThread, 'agents'>) {
  return thread.agents.map(({ id }) => {
    const profile = team.agents.find(agent => agent.id === id);
    const parsed = parseAgentId(id);
    const known = agentSkills(team, id);
    return { id, provider: profile?.provider ?? parsed?.provider ?? '', name: profile?.name ?? parsed?.name ?? id, skills: known?.skills ?? [], tags: known?.tags ?? [] };
  });
}

// Live on-call entries, as the web app shows them.
export const onCallView = (team: Team, now: number) => team.onCall.filter(entry => !hasEnded(entry, now)).map(entry => ({
  agentId: entry.agentId, provider: entry.provider, name: entry.name, skills: entry.skills,
  intervalMinutes: entry.intervalMinutes, wakeMethod: entry.wakeMethod, startedAt: entry.startedAt,
  lastCheckAt: entry.lastCheckAt, endsAt: entry.endsAt, stale: isStale(entry, now),
}));

// Grows with every write of team.json and every time an entry turns stale or ends, so the web app
// sees changes that come from the clock alone. A write adds 4; one entry can only take back 2.
export function teamRevision(team: Team, now: number): number {
  return team.revision * 4 + team.onCall.reduce((sum, entry) => sum + (hasEnded(entry, now) ? 2 : isStale(entry, now) ? 1 : 0), 0);
}

// Drops what is no longer needed, to keep the file small.
export function tidyTeam(team: Team, threads: Pick<ChatThread, 'taskId' | 'status'>[], now: number): void {
  team.onCall = team.onCall.filter(entry => now - Date.parse(entry.endsAt) < KEEP_ENDED_MS);
  const finished = new Set(threads.filter(thread => isTerminal(thread.status)).map(thread => thread.taskId));
  team.tasks = team.tasks.filter(task => !finished.has(task.taskId));
}

// True when `body` addresses the agent as @name.
export function mentions(body: string, agentName: string): boolean {
  const escaped = agentName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9._-])@${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, 'i').test(body);
}
