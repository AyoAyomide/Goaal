// Who a task is for (`assignee`) and who worked on it (`workers`). Shared by the web app, the
// local server, the MCP server and the CLI.
//
// A person or agent is one text value, so that a merge of two edits keeps one whole value:
//   person:Sam Rivera            a person
//   agent:claude-code:max        an AI agent: its provider and its name, without the session
//   member/<member ID>/person:…  the same, from another member of a shared goal
// Without a member, it belongs to this computer. Goals are sent with everyone's member ID
// (peopleToWire), and your own ID is taken off again on arrival (peopleFromWire).
//
// Names are labels that people and agents choose. They are not proof of who did something.
import { AGENT_NAME_PATTERN, MEMBER_PREFIX, PROVIDER_PATTERN } from './agent-identity.ts';
import type { AgentIdentity } from './agent-identity.ts';
import { isFor } from './known-agents.ts';
import { cleanName } from './member-profile.ts';
import type { GoalNode, TaskWorker } from './types.ts';

export interface TaskPerson {
  kind: 'person' | 'agent';
  name: string;
  // Agents only.
  provider?: string;
  // Set for another member of a shared goal.
  memberId?: string;
}

const MEMBER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_REFERENCE = 300;
// Kept per task; the ones who worked on it longest ago are dropped first.
export const MAX_WORKERS = 50;
export const PERSON_FORMAT = 'Write agent:<provider>:<name> for an AI agent, such as agent:claude-code:max, or person:<name>, such as person:Sam.';

export function personRef({ kind, name, provider, memberId }: TaskPerson): string {
  return `${memberId ? `${MEMBER_PREFIX}${memberId}/` : ''}${kind}:${kind === 'agent' ? `${provider}:` : ''}${name}`;
}

// Null when the text is not a person or agent this version knows.
export function parsePerson(ref: unknown): TaskPerson | null {
  if (typeof ref !== 'string' || ref.length > MAX_REFERENCE) return null;
  let rest = ref;
  let memberId: string | undefined;
  if (rest.startsWith(MEMBER_PREFIX)) {
    const slash = rest.indexOf('/', MEMBER_PREFIX.length);
    memberId = rest.slice(MEMBER_PREFIX.length, slash);
    if (slash < 0 || !MEMBER_ID.test(memberId)) return null;
    rest = rest.slice(slash + 1);
  }
  const from = memberId ? { memberId } : {};
  if (rest.startsWith('person:')) {
    const name = rest.slice('person:'.length);
    return name && cleanName(name) === name ? { kind: 'person', name, ...from } : null;
  }
  const [kind, provider, name, ...more] = rest.split(':');
  return kind === 'agent' && !more.length && PROVIDER_PATTERN.test(provider ?? '') && AGENT_NAME_PATTERN.test(name ?? '')
    ? { kind: 'agent', provider, name, ...from } : null;
}

// Checks what someone typed or an agent sent, and returns it in the stored form.
export function readPerson(value: string): string {
  const text = value.trim();
  const person = parsePerson(text) ?? parsePerson(text.startsWith('person:') ? `person:${cleanName(text.slice('person:'.length))}` : text);
  if (!person) throw new Error(`Not a person or agent: ${cleanName(value) || '(empty)'}. ${PERSON_FORMAT}`);
  return personRef(person);
}

// "max (claude)" or "Sam".
export function personLabel(ref: string): string {
  const person = parsePerson(ref);
  if (!person) return 'someone this version of Goaal does not know';
  return person.kind === 'agent' ? `${person.name} (${person.provider})` : person.name;
}

// Agent names ignore case, as mentions and hand-offs do.
export function samePerson(a: string | undefined, b: string | undefined): boolean {
  if (a === b) return true;
  const [one, two] = [parsePerson(a), parsePerson(b)];
  return Boolean(one && two && one.kind === two.kind && one.provider === two.provider && one.memberId === two.memberId
    && one.name.toLowerCase() === two.name.toLowerCase());
}

// Whether a task for `assignee` is for this agent, also when one of them has a handle from before. An agent of another
// member is never this one.
export function isAssignedTo(assignee: string | undefined, agent: AgentIdentity): boolean {
  const person = parsePerson(assignee);
  return person?.kind === 'agent' && !person.memberId && isFor({ provider: person.provider!, name: person.name }, agent);
}

// Notes that someone worked on a task, and with `done`, that they finished it.
export function recordWorker(node: GoalNode, ref: string, at: string, done = false): void {
  const workers = node.workers ?? [];
  const known = workers.find(worker => samePerson(worker.id, ref));
  if (known) {
    known.lastAt = at;
    if (done) known.doneAt = at;
    else delete known.doneAt;
  } else workers.push({ id: ref, firstAt: at, lastAt: at, ...(done ? { doneAt: at } : {}) });
  while (workers.length > MAX_WORKERS) {
    workers.splice(workers.reduce((oldest, worker, index) => worker.lastAt < workers[oldest].lastAt ? index : oldest, 0), 1);
  }
  node.workers = workers;
}

const isDate = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

// Checked before a goal is saved. People of a kind that a newer version adds are let through.
export function validPeople(node: { assignee?: unknown; workers?: unknown }): boolean {
  const isRef = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_REFERENCE;
  if (node.assignee !== undefined && !isRef(node.assignee)) return false;
  if (node.workers === undefined) return true;
  if (!Array.isArray(node.workers) || node.workers.length > MAX_WORKERS * 4) return false;
  const ids = new Set<unknown>();
  return node.workers.every((worker: Partial<TaskWorker> | null) => {
    if (!worker || !isRef(worker.id) || ids.has(worker.id) || !isDate(worker.firstAt) || !isDate(worker.lastAt) ||
      (worker.doneAt !== undefined && !isDate(worker.doneAt))) return false;
    ids.add(worker.id);
    return true;
  });
}

// The valid workers of an imported task, as its `workers` field.
export function keptWorkers(value: unknown, allowed: (ref: unknown) => boolean = ref => Boolean(parsePerson(ref))): { workers?: TaskWorker[] } {
  if (!Array.isArray(value)) return {};
  const seen = new Set<string>();
  const workers = value.filter((worker: TaskWorker | null): worker is TaskWorker => {
    if (!allowed(worker?.id) || seen.has(worker!.id) || !validPeople({ workers: [worker] })) return false;
    seen.add(worker!.id);
    return true;
  }).slice(-MAX_WORKERS).map(({ id, firstAt, lastAt, doneAt }) => ({ id, firstAt, lastAt, ...(doneAt ? { doneAt } : {}) }));
  return workers.length ? { workers } : {};
}

// Changes everyone who is named in a goal: whom tasks are for, who worked on them, and who wrote rules. Null: leave them out.
export function eachPerson(tree: GoalNode, change: (ref: string) => string | null): void {
  if (tree.assignee !== undefined) {
    const assignee = change(tree.assignee);
    if (assignee) tree.assignee = assignee;
    else delete tree.assignee;
  }
  if (tree.workers) {
    const workers = new Map<string, TaskWorker>();
    for (const worker of tree.workers) {
      const id = change(worker.id);
      if (id && !workers.has(id)) workers.set(id, { ...worker, id });
    }
    tree.workers = [...workers.values()];
  }
  if (tree.rules) {
    tree.rules = tree.rules.flatMap(rule => {
      const by = change(rule.by);
      return by ? [{ ...rule, by }] : [];
    });
  }
  for (const child of tree.children || []) eachPerson(child, change);
}

// Before a goal is sent: people of this computer get your member ID. Changes `tree`.
export function peopleToWire<T extends GoalNode>(tree: T, me: string): T {
  eachPerson(tree, ref => ref.startsWith(MEMBER_PREFIX) ? ref : `${MEMBER_PREFIX}${me}/${ref}`);
  return tree;
}

// After a goal arrives: people with your own member ID, or one you had before you left and joined
// again, are of this computer again.
export function peopleFromWire(tree: GoalNode, me: string, past: string[] = []): void {
  const mine = [me, ...past].map(id => `${MEMBER_PREFIX}${id}/`);
  eachPerson(tree, ref => ref.slice(mine.find(prefix => ref.startsWith(prefix))?.length ?? 0));
}

// Takes out what another member may not send: values that are not valid, and people without a
// member ID, who would pass as people of this computer.
export function cleanWirePeople(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 100) return;
  const node = value as { assignee?: unknown; workers?: unknown; children?: unknown };
  const allowed = (ref: unknown): boolean => Boolean(parsePerson(ref)?.memberId);
  if (!allowed(node.assignee)) delete node.assignee;
  const { workers } = keptWorkers(node.workers, allowed);
  if (workers) node.workers = workers;
  else delete node.workers;
  if (Array.isArray(node.children)) for (const child of node.children) cleanWirePeople(child, depth + 1);
}
