#!/usr/bin/env node
// Gives the same chats and work on tasks to the TypeScript and the Rust version, each with its own
// folder, and stops at the first difference: in an answer, or in a row of the database. Then both
// write to one folder at once, and some are killed half-way.
//
//   cargo build --release -p goaal-tools --example chats
//   node scripts/compare-chats.ts [rounds=1000] [seed=1] [seconds of writing at once=20]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { goalWork, readChatHistory } from '../packages/server/src/models/chat-history.ts';
import { createChatRepository } from '../packages/server/src/models/chat-repository.ts';
import { hasChat } from '../packages/server/src/models/chat-schema.ts';
import { fitChats, hasMore, mergeWire, needsRebuild, parseWire, toWire, wireDigest } from '../packages/server/src/models/chat-shared.ts';
import { callChatTool, callGoalToolWithChats, reopenChat } from '../packages/server/src/tools/chat-tools.ts';
import { callWorkTool } from '../packages/server/src/tools/work-tools.ts';

type Json = Record<string, any>;
const [rounds = 1000, seed = 1, seconds = 20] = process.argv.slice(2).map(Number);
const RUST = process.env.GOAAL_COMPARE_RUST ?? fileURLToPath(new URL(`../target/release/examples/chats${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));

// readline also ends a line at U+2028, which JSON may hold.
async function* lines(input: AsyncIterable<Buffer>): AsyncGenerator<string> {
  let parts: Buffer[] = [];
  for await (let chunk of input) {
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10)) {
      yield Buffer.concat([...parts, chunk.subarray(0, end)]).toString('utf8');
      parts = [];
      chunk = chunk.subarray(end + 1);
    }
    parts.push(chunk);
  }
}

// The same requests as packages/cli/tools/examples/chats.rs.
// Only once the goal tools are in the Rust version too.
const WITH_GOALS = Boolean(process.env.GOAAL_COMPARE_GOALS);
let clock = 0;
async function typescript(chats: ReturnType<typeof createChatRepository>, request: Json): Promise<unknown> {
  if (request.now) clock = request.now;
  const { goalId, input } = request;
  switch (request.do) {
    case 'chat': return callChatTool(chats, request.name, input);
    case 'work': return callWorkTool(chats, request.name, input);
    case 'goal': return callGoalToolWithChats(chats, request.name, input);
    case 'reopen': return reopenChat(chats, goalId, request.taskId);
    case 'goals': return (await chats.workspace.read()).workspace;
    case 'save': await chats.workspace.compareAndSwap((await chats.workspace.read()).revision, request.workspace); return null;
    case 'history': return readChatHistory(chats, chats.workspace, goalId, request.page);
    case 'goalWork': return goalWork(chats, goalId);
    case 'changes': return chats.workspace.tables()!.chats.changes().map(({ goalId, work, messages }) => [goalId, work, messages]);
    case 'readGoal': return { threads: await chats.readGoal(goalId), team: await chats.readGoalTeam(goalId), shared: await chats.readGoalShared(goalId), saves: await chats.readSaves(goalId) };
    case 'merge': {
      const wire = parseWire(request.wire);
      if (!wire) return 'no chats';
      return chats.change(goalId, async (threads, earlier, _team, shared) => {
        mergeWire(threads, shared, wire, { goalId, dataDirectory: chats.directory, me: request.me, now: clock, otherTasks: new Set(request.otherTasks), earlier });
        return structuredClone({ wire, threads, shared });
      });
    }
    case 'wire': {
      const threads = (await chats.readGoal(goalId)).filter(hasChat);
      const shared = await chats.readGoalShared(goalId);
      const wire = toWire(threads, shared, request.me, request.since ?? null);
      const { wire: fitted, trimmed } = fitChats(wire, request.budget);
      const me = request.me.id;
      return { rebuild: needsRebuild(shared, threads), trimmed, more: hasMore(wire, fitted, me), less: hasMore(fitted, wire, me), all: hasMore(fitted, null, me), wire, fitted };
    }
    case 'digest': return wireDigest(parseWire(request.wire), request.me);
  }
  throw new Error(`Unknown request: ${request.do}`);
}

if (process.env.GOAAL_COMPARE_WRITER) {
  // This file again, as one of the processes that write at once. They use the real time.
  const chats = createChatRepository(process.env.GOAAL_COMPARE_WRITER);
  for await (const line of lines(process.stdin)) {
    const reply = await typescript(chats, JSON.parse(line)).then(value => ({ value }), (error: Error) => ({ error: error.message }));
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
  process.exit();
}

class Driver {
  readonly child: ChildProcess;
  private readonly waiting: ((line: string) => void)[] = [];
  constructor(command: string, args: string[], env: Record<string, string> = {}) {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
    this.child = child;
    child.setMaxListeners(0);
    child.stdin!.on('error', () => {});
    void (async () => { for await (const line of lines(child.stdout!)) this.waiting.shift()?.(line); })().catch(() => {});
  }
  ask(text: string): Promise<Json> {
    return new Promise((resolve, reject) => {
      this.waiting.push(line => resolve(JSON.parse(line)));
      this.child.once('exit', () => reject(new Error('The program ended.')));
      this.child.stdin!.write(`${text}\n`);
    });
  }
}
function same(actual: string, expected: string, about: string): void {
  if (actual === expected) return;
  let at = 0;
  while (actual[at] === expected[at]) at++;
  const near = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 300), at + 300));
  throw new Error(`${about}\n  Rust:       ${near(actual)}\n  TypeScript: ${near(expected)}`);
}
const rust = (folder: string, env = {}): Driver => new Driver(RUST, [folder], env);
const node = (folder: string): Driver => new Driver(process.execPath, [fileURLToPath(import.meta.url)], { GOAAL_COMPARE_WRITER: folder });

// Each version makes its own random IDs. In what is compared, and in the next requests, they are named
// by the order in which they came: of the same length, because the length of an answer matters.
class Names {
  private readonly known = new Map<string, string>();
  private readonly real = new Map<string, string>();
  private readonly folder: string;
  constructor(folder: string) { this.folder = folder; }
  hide(text: string): string {
    // The goal tools take the real time, which is long after the time of the chats here.
    return text.replaceAll(this.folder, '<folder>').replace(/20(?!24)\d\d-\d\d-\d\dT[\d:.]{12}Z/g, '<now>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}|(?<=:)[0-9a-f]{8}(?![0-9a-f-])/g, id => {
      if (!this.known.has(id)) {
        const name = `ID${String(this.known.size + 1).padStart(id.length - 2, 'x')}`;
        this.known.set(id, name);
        this.real.set(name, id);
      }
      return this.known.get(id)!;
    });
  }
  show(text: string): string { return text.replaceAll('<now>', '2025-06-07T08:09:10.111Z').replace(/IDx*\d+/g, name => this.real.get(name) ?? name); }
}

let state = seed;
const random = (): number => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];
const chance = (part: number): boolean => random() < part;
let next = 0;
const some = <T>(value: () => T, part = 0.4): T | undefined => chance(part) ? value() : undefined;

const TEXTS = ['Book the van', 'Pay', 'half \ud83d emoji', 'nul\u0000l', '日本語 👩‍👩‍👧 long '.repeat(60), '"quoted" \\ \n\t\u0001 \u2028', '  spaces  ', '@max can you look?', '@Ann. and @maxi', 'sam@max.com', 'x'.repeat(700), 'İstanbul and vans', '100% of_it', 'ß\u0130'.repeat(300) + ' van'];
const NAMES = [['claude', 'max'], ['codex', 'ann'], ['claude', 'Max'], ['gemini', 'bo b.']];
const SKILLS = ['code', 'vision', 'writing', 'unity', 'Browser', 'c#'];
const ME = { id: 'me_1', name: 'Me' };
const at = (time: number): string => new Date(time).toISOString();

function newTask(goal: number, index: string): Json {
  return {
    id: `node_${goal}_${index}`, title: pick(['Find a place', 'Pack', ' ', 'half \ud83d', 'Call three agents']), shortId: `id_${goal}${index}`,
    ...(chance(0.25) ? { assignee: pick(['agent:claude:max', 'agent:codex:ann', 'person:user', 'member/m1/agent:claude:max', 'agent:claude:Max']) } : {}),
    ...(chance(0.2) ? { rules: [{ id: `rule_${goal}_${index}`, text: 'Test it', by: pick(['person:user', 'member/m1/person:user']) }] } : {}),
    ...(chance(0.2) ? { notes: '- [x] one\n- [ ] two' } : {}), ...(chance(0.1) ? { completed: true } : {}),
  };
}
const newGoal = (goal: number): Json => ({
  id: `tab_${goal}`,
  tree: {
    ...newTask(goal, '0'), ...(goal % 2 ? { reviewStep: true } : {}), ...(goal === 2 ? { sharedIds: true } : {}),
    children: Array.from({ length: 5 }, (_, index) => ({ ...newTask(goal, String(index + 1)), ...(index < 2 ? { children: [newTask(goal, `${index + 1}1`)] } : {}) })),
  },
});
const tasksOf = (goal: Json): Json[] => { const found: Json[] = []; const walk = (task: Json): void => { found.push(task); task.children?.forEach(walk); }; walk(goal.tree); return found; };

function checkpoint(thread: Json | undefined, finishing: boolean): Json {
  const messages: Json[] = thread?.messages ?? [];
  const criteria: string[] = thread?.request.acceptanceCriteria ?? [];
  const good = chance(0.85);
  return {
    throughMessageId: chance(0.8) ? messages.at(-1)?.id ?? '' : chance(0.5) && messages.length ? pick(messages).id : pick(['', 'msg_none']),
    summary: chance(0.1) ? 'y'.repeat(20000) : pick(TEXTS), completedSteps: some(() => [pick(TEXTS)]) ?? [], nextStep: finishing === good ? null : pick(TEXTS),
    blockers: good ? [] : ['Waiting'], decisions: [], checks: criteria.filter(() => good || chance(0.5)).map(name => ({ name, command: some(() => 'npm test') ?? null, result: good ? 'passed' : pick(['passed', 'failed', 'not_run']), evidence: 'Seen' })),
    artifacts: some(() => [{ path: '/tmp/a', description: 'File' }]) ?? [],
    pendingOperations: some(() => [{ id: 'op1', action: 'Send', state: good ? 'confirmed' : 'unknown', evidence: 'mail' }], 0.2) ?? [],
  };
}
const context = (): Json => ({ projectRoot: '/tmp/x', branch: some(() => 'main') ?? null, baseCommit: null, workingTreeSummary: null, relatedFiles: [{ path: 'a.ts', description: 'Code' }] });

function answers(goal: Json, taskId: string): Json[] | undefined {
  const path = (task: Json): Json[] | undefined => task.id === taskId ? [task] : (task.children ?? []).map(path).filter(Boolean).map((below: Json[]) => [task, ...below])[0];
  const rules = (path(goal.tree) ?? []).flatMap(task => task.rules ?? []).filter((rule: Json) => !rule.by.startsWith('member/'));
  return rules.length || chance(0.1) ? rules.filter(() => chance(0.95)).map((rule: Json) => ({ ruleId: rule.id, followed: chance(0.7), note: 'Because' })) : undefined;
}

function wireFor(goal: Json, threads: Json[]): Json {
  const time = (): string => at(clock - below(3 * 3_600_000) + (chance(0.05) ? 90 * 86_400_000 : 0));
  const list = Array.from({ length: 1 + below(3) }, () => {
    const task = pick(tasksOf(goal));
    const known: Json[] = threads.find(thread => thread.taskId === task.id)?.messages ?? [];
    const id = (): string => chance(0.15) && known.length ? pick(known).id : `msg_m${++next}`;
    const messages: Json[] = Array.from({ length: 1 + below(5) }, () => ({
      id: id(), member: pick(['m1', 'm2', 'me_1']), kind: pick(['user', 'user', 'agent', 'tool']), agent: some(() => pick(['claude:max:0badcafe', 'codex:ann:12345678'])),
      type: pick(['progress', 'question', 'answer', 'completion']), createdAt: time(), replyTo: null, body: pick(TEXTS),
    }));
    for (const message of messages) if (chance(0.5)) message.replyTo = pick([...messages, ...known, { id: 'msg_gone' }]).id;
    if (chance(0.8)) Object.assign(messages[0], { kind: 'user', type: 'request', agent: undefined, replyTo: null });
    return {
      taskId: chance(0.95) ? task.id : 'node_of_another_goal', title: pick(TEXTS), createdAt: time(), request: { messageId: messages[0].id, acceptanceCriteria: ['Done'], constraints: [] },
      status: { value: pick(['ready', 'in_progress', 'blocked', 'paused', 'done', 'cancelled']), at: time(), member: pick(['m1', 'm2', 'me_1']) }, trimmed: some(() => true, 0.2), messages,
    };
  });
  return chance(0.04) ? pick<any>([{}, null, { shared: false }, { shared: true, members: 'x', list: [{ taskId: 5 }] }]) : { shared: true, members: [{ id: 'm1', name: 'Bo' }, { id: 'm2', name: pick(['Eva', 'Eve']), kind: 'agent', providerHandle: 'claude' }].filter(() => chance(0.8)), list };
}

// One request, made from what the TypeScript version has now.
function request(goals: Json[], read: (goalId: string) => Json): Json {
  const goal = pick(goals);
  const { threads, team } = read(goal.id) as { threads: Json[]; team: Json };
  const task = pick(tasksOf(goal));
  // Mostly work that is there already.
  const live = threads.filter(item => item.lease && Date.parse(item.lease.expiresAt) > clock);
  // Someone who works on a task goes on with it, most of the time.
  const goesOn = live.length > 0 && chance(0.7);
  const thread: Json | undefined = goesOn ? pick(live) : threads.length && chance(0.75) ? pick(threads) : threads.find(item => item.taskId === task.id);
  const taskId: string = thread?.taskId ?? task.id;
  const messages: Json[] = thread?.messages ?? [];
  const [providerHandle, agentName] = pick(NAMES);
  const agents: string[] = [...(thread?.agents ?? []).map((agent: Json) => agent.id), ...team.onCall.map((entry: Json) => entry.agentId)];
  const agentId = agents.length ? pick(agents) : 'claude:max:00000000';
  const lease = thread?.lease;
  const own = { agentId: lease && chance(0.95) ? lease.agentId as string : agentId };
  const lead = { taskId: chance(0.9) ? taskId : pick([tasksOf(goal).find(item => item.id === taskId)?.shortId ?? taskId, thread?.id ?? 'chat_none', 'node_none', 'id_999', 'g']), expectedRevision: (thread?.revision ?? 0) + (chance(0.05) ? 1 : 0) };
  const chat = (name: string, input: Json): Json => ({ do: 'chat', name: `goaal_chat_${name}`, input });
  const work = (name: string, input: Json): Json => ({ do: 'work', name, input: { taskId: lead.taskId, ...input } });
  const skills = some(() => SKILLS.filter(() => chance(0.5)));
  const needs = some(() => ['code', 'vision', 'code'].filter(() => chance(0.4)), 0.3);
  const nextAgent = some(() => pick(['max', '@ann', 'bo b.', 'zed']), 0.3);
  const user = { ...lead, userId: chance(0.95) ? 'user' : 'member/m1/', reason: pick(TEXTS) };
  const claimed = { claimId: lease?.id ?? 'lease_none', ...own };
  const progress = (finishing: boolean): Json => {
    const { throughMessageId, summary, nextStep, blockers: _, ...rest } = checkpoint(thread, finishing);
    return { summary, ...(finishing ? {} : { nextStep: nextStep ?? 'Go on' }), readMessageId: throughMessageId || undefined, context: some(() => ({ branch: 'dev' }), 0.2), ...Object.fromEntries(Object.entries(rest).filter(() => chance(0.6))), ...(finishing ? { checks: rest.checks } : {}) };
  };
  const choice = goesOn ? pick([16, 20, 25, 40, 43, 44, 47, 50, 50, 77, 79, 80, 82, 85, 86, 87]) : chance(0.3) ? pick([12, 34, 35, 70, 71, 72]) : below(100);
  if (choice < 13 && !goesOn) return chat('create_thread', { taskId: chance(0.8) ? (tasksOf(goal).find(item => !threads.some(known => known.taskId === item.id)) ?? task).id : lead.taskId, userId: 'user', request: pick(TEXTS), acceptanceCriteria: chance(0.95) ? ['Two visits', 'Paid'].slice(below(2)) : ['a', 'a'], context: some(context), needs });
  if (choice < 15) return chat('join', { taskId: lead.taskId, providerHandle, agentName, skills });
  if (choice < 33) {
    const authorKind = pick(['user', 'agent', 'agent', 'tool']);
    const earlier = messages.length && chance(0.1) ? pick(messages) : undefined;
    if (earlier) return chat('append_message', { taskId: lead.taskId, authorKind: earlier.author.kind, authorId: earlier.author.id, clientRequestId: earlier.clientRequestId, body: chance(0.8) ? earlier.body : 'other', type: ['progress', 'decision', 'question', 'answer', 'error'].includes(earlier.type) ? earlier.type : 'progress', replyTo: earlier.replyTo });
    return chat('append_message', { taskId: lead.taskId, authorKind, authorId: authorKind === 'agent' ? own.agentId : authorKind === 'tool' ? 'npm' : 'user', agentId: authorKind === 'tool' ? agentId : undefined, clientRequestId: `request-${++next}`, body: pick(TEXTS), type: pick(['progress', 'decision', 'question', 'answer', 'error']), replyTo: chance(0.5) && messages.length ? pick(messages).id : chance(0.05) ? 'msg_none' : null });
  }
  if (choice < 39) return chat('claim_task', { ...lead, providerHandle, agentName, skills, agentId: some(() => agentId, 0.3) });
  if (choice < 42) return chat('renew_claim', { ...lead, ...own, leaseId: lease?.id ?? 'lease_none' });
  if (choice < 46) return chat('save_checkpoint', { ...lead, ...own, leaseId: lease?.id ?? 'lease_none', checkpoint: checkpoint(thread, false), context: some(context, 0.2) });
  if (choice < 49) return chat('release_task', { ...lead, ...own, leaseId: lease?.id ?? 'lease_none', checkpoint: checkpoint(thread, false), status: some(() => pick(['ready', 'blocked'])), needs, nextAgent });
  if (choice < 52) return chat('complete_task', { ...lead, ...own, leaseId: lease?.id ?? 'lease_none', checkpoint: checkpoint(thread, true), rules: answers(goal, taskId), brokenRulesAccepted: some(() => true) });
  if (choice < 57) return chat(pick(['pause_task', 'resume_task', 'resume_task', 'cancel_task']), user);
  if (choice < 60) return chat('get_thread', { taskId: lead.taskId, agentId: some(() => agentId), limit: some(() => 1 + below(5)), beforeMessageId: some(() => messages.length ? pick(messages).id : 'msg_none', 0.3) });
  if (choice < 61) return chat('list_threads', { status: some(() => pick(['ready', 'done', 'paused'])) });
  if (choice < 62) return chat('search', { query: pick(['van', 'half', 'x', '100% of_it', '  the VAN ', '日本語', 'İstanbul', '%']), goalId: some(() => pick([goal.id, goal.tree.shortId, 'tab_none'])), limit: some(() => 3) });
  if (choice < 63) return chat('set_skills', { agentId, skills: skills ?? ['code'], goalId: some(() => goal.id) });
  if (choice < 67) return chat('on_call', { action: pick(['start', 'start', 'check', 'leave', 'list']), goalId: some(() => goal.id, 0.8), agentId: some(() => agentId, 0.6), providerHandle: some(() => providerHandle, 0.9), agentName: some(() => agentName, 0.9), skills, intervalMinutes: some(() => 5 + below(30)), hours: some(() => pick([1, 0.37, 24])), wakeMethod: some(() => 'cron'), taskId: some(() => lead.taskId, 0.2) });
  if (choice < 70) return chat('inbox', { agentId, goalId: some(() => goal.id, 0.3) });
  if (choice < 76) return work('claim_task', { providerHandle, agentName, skills, agentId: some(() => agentId, 0.2), userAgreed: some(() => true) });
  if (choice < 78) return work('renew_claim', claimed);
  if (choice < 81) return work('save_progress', { ...claimed, ...progress(false) });
  if (choice < 84) return work('hand_off_task', { ...claimed, ...progress(false), status: some(() => pick(['ready', 'blocked'])), blockers: some(() => ['No key'], 0.2), needs, nextAgent });
  if (choice < 88) return work('finish_task', { ...claimed, ...progress(true), rules: answers(goal, taskId), brokenRulesAccepted: some(() => true) });
  if (choice < 90) return work('set_work_status', { status: pick(['ready', 'paused', 'cancelled']), reason: 'Asked', userId: some(() => 'user') });
  if (choice < 92) return work('get_task_work', {});
  if (WITH_GOALS && chance(0.3)) return { do: 'goal', ...pick([
    { name: 'set_task_state', input: { nodeId: taskId, tabId: goal.id, state: pick(['open', 'complete', 'review']), reason: some(() => pick(TEXTS)), by: some(() => pick(['person:Sam', 'agent:claude:max'])) } },
    { name: 'toggle_task', input: { nodeId: taskId, tabId: goal.id, completed: some(() => chance(0.5)), by: some(() => 'person:Sam') } },
    { name: 'assign_task', input: { nodeId: taskId, tabId: goal.id, assignee: pick(['agent:claude:max', 'person:Sam']) } },
  ]) };
  if (choice < 93) return { do: 'reopen', goalId: goal.id, taskId };
  if (choice < 95) return { do: 'history', goalId: chance(0.9) ? goal.id : undefined, page: { newest: some(() => 1 + below(6)), post: some(() => messages.length ? pick(messages).id : 'msg_none'), search: some(() => pick(['van', 'x', '%'])) } };
  if (choice < 98) return { do: 'merge', goalId: goal.id, me: ME.id, otherTasks: ['node_of_another_goal'], wire: wireFor(goal, threads) };
  if (choice < 99) return { do: 'wire', goalId: goal.id, me: ME, since: some(() => at(clock - below(86_400_000))), budget: pick([500, 3000, 20000, 4194304]) };
  return { do: 'digest', me: 'm1', wire: wireFor(goal, []) };
}

const MACHINE = { saved_at: true, day: true };
function dump(folder: string, names: Names): string {
  const database = new DatabaseSync(join(folder, 'goaal.db'));
  const rows = ['work', 'claims', 'messages', 'goal_chats', 'goals', 'nodes'].flatMap(table => {
    try { return (database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Json[]).map(row => `${table} ${JSON.stringify(row, (key, value) => key in MACHINE ? undefined : value)}`); }
    catch (error) { if (/no such table/.test((error as Error).message)) return []; throw error; }
  });
  database.close();
  return names.hide(rows.join('\n'));
}

const root = mkdtempSync(join(tmpdir(), 'goaal-compare-'));
const drivers: Driver[] = [];
try {
  // Of the same length: a path is part of some answers.
  const folders = { ts: join(root, 'typescript'), rust: join(root, 'rust-rust-') };
  const names = { ts: new Names(folders.ts), rust: new Names(folders.rust) };
  const one = createChatRepository(folders.ts, { now: () => clock });
  const two = rust(folders.rust);
  drivers.push(two);
  const counts: Record<string, [number, number]> = {};
  const both = async (request: Json): Promise<Json> => {
    const text = JSON.stringify({ ...request, now: clock });
    const expected = names.ts.hide(JSON.stringify(await typescript(one, JSON.parse(names.ts.show(text))).then(value => ({ value: value ?? null }), (error: Error) => ({ error: error.message }))));
    const actual = names.rust.hide(JSON.stringify(await two.ask(names.rust.show(text))));
    // Text that holds half an emoji can't be part of an error in Rust.
    const lossy = (text: string): string => text.startsWith('{"error"') ? text.replace(/\\\\ud83d|\\ud83d(?!\\u)/g, '\ufffd') : text;
    same(lossy(actual), lossy(expected), `Another answer to ${text.slice(0, 3000)}`);
    const reply = JSON.parse(expected) as Json;
    const count = counts[request.name ?? request.do] ??= [0, 0];
    count[reply.error === undefined ? 0 : 1]++;
    if (process.env.GOAAL_COMPARE_ERRORS && reply.error) console.log(`${request.name ?? request.do}: ${reply.error.slice(0, 160)}`);
    return reply;
  };
  clock = Date.parse('2024-05-06T07:08:09.123Z');
  await both({ do: 'save', workspace: { tabs: [newGoal(1), newGoal(2), newGoal(3), newGoal(4)] } });
  for (let round = 0; round < rounds; round++) {
    clock += pick([0, 1, 900, 5000, 9000, 20_000, ...(chance(0.4) ? [60_000, 130_000] : []), ...(chance(0.1) ? [3_700_000, 30 * 3_600_000] : [])]);
    const { tabs } = (await both({ do: 'goals' })).value as { tabs: Json[] };
    const read = new Map<string, Json>();
    for (const { id } of tabs) read.set(id, (await both({ do: 'readGoal', goalId: id })).value);
    if (round % 100 === 99) {
      // Fresh tasks: most of the old ones are finished or cancelled by now.
      await both({ do: 'save', workspace: { tabs: [...tabs.slice(tabs.length > 3 ? 1 : 0), newGoal(5 + (round - 99) / 100)] } });
    } else if (chance(0.03)) {
      // The user edits the goals: other assignees, ticked tasks, a deleted task or goal.
      const task = pick(tabs.flatMap(tasksOf));
      const action = below(6);
      if (action === 0) task.assignee = pick(['agent:codex:ann', 'agent:claude:max']);
      else if (action === 1) delete task.assignee;
      else if (action === 2) { task.completed = false; delete task.review; task.notes = '- [x] one'; }
      else if (action === 3 && task.children) task.children = task.children.slice(1);
      else if (action === 4 && tabs.length > 2 && chance(0.3)) tabs.splice(below(tabs.length), 1);
      else delete task.rules;
      await both({ do: 'save', workspace: { tabs } });
    } else await both(request(tabs, id => read.get(id)!));
    if (chance(0.05)) for (const { id } of tabs) await both({ do: 'goalWork', goalId: id });
    if (round % 10 === 0 || round === rounds - 1) {
      await both({ do: 'changes' });
      same(dump(folders.rust, names.rust), dump(folders.ts, names.ts), `Other rows after round ${round}`);
    }
  }
  one.workspace.close();
  console.log(`ok - ${rounds} rounds with seed ${seed}. Done and refused:`, JSON.stringify(counts));

  // Now both at once, on one goal. Every post that was confirmed must be there, and a task has one owner.
  const shared = join(root, 'shared');
  cpSync(folders.rust, shared, { recursive: true });
  const first = createChatRepository(shared);
  const goal = { id: 'tab_busy', tree: { id: 'node_busy', title: 'Busy', children: [{ id: 'node_claim', title: 'Claim me' }] } };
  await first.workspace.update(workspace => { workspace.tabs.push(goal as never); });
  await callChatTool(first, 'goaal_chat_create_thread', { taskId: 'node_busy', userId: 'user', request: 'Talk', acceptanceCriteria: ['Done'] });
  first.workspace.close();
  const posted = new Set<string>();
  const end = Date.now() + seconds * 1000;
  let killed = 0;
  let waited = 0;
  let claims = 0;
  await Promise.all(Array.from({ length: 6 }, async (_, index) => {
    while (Date.now() < end) {
      const writer = index % 2 ? rust(shared, { GOAAL_COMPARE_CLOCK: '1' }) : node(shared);
      drivers.push(writer);
      const stop = Date.now() + 500 + Math.random() * 3000;
      // The last of each kind is killed at any moment, also while it saves.
      const timer = index > 3 ? setTimeout(() => { killed++; writer.child.kill('SIGKILL'); }, stop - Date.now()) : undefined;
      const ask = (request: Json): Promise<Json> => writer.ask(JSON.stringify(request));
      try {
        while (Date.now() < Math.min(stop + (timer ? 1000 : 0), end)) {
          const id = `post-${index}-${++next}`;
          const reply = await ask({ do: 'chat', name: 'goaal_chat_append_message', input: { taskId: 'node_busy', authorKind: 'user', authorId: 'user', clientRequestId: id, body: `from ${index}` } });
          // A killed process keeps its lock for 10 seconds, and nobody waits much longer than that.
          if (reply.error === 'Lock file is already being held') { waited++; continue; }
          assert.equal(reply.error, undefined);
          posted.add(id);
          const claim = await ask({ do: 'work', name: 'claim_task', input: { taskId: 'node_claim', providerHandle: 'claude', agentName: `w${index}`, userAgreed: true } });
          if (claim.error) continue;
          claims++;
          const { agentId, claim: { id: claimId } } = claim.value;
          // Nobody else can have it now, so handing it on must work.
          for (;;) {
            const done = await ask({ do: 'work', name: 'hand_off_task', input: { taskId: 'node_claim', agentId, claimId, summary: 'Mine', nextStep: 'Yours' } });
            if (done.error === 'Lock file is already being held') continue;
            assert.equal(done.error, undefined);
            break;
          }
        }
      } catch (error) { if (!timer || (error as Error).message !== 'The program ended.') throw error; }
      finally { clearTimeout(timer); writer.child.kill(); }
    }
  }));
  const last = rust(shared);
  drivers.push(last);
  const readings = [];
  for (const { id } of (await first.workspace.read()).workspace!.tabs) {
    const expected = JSON.stringify(await typescript(first, { do: 'readGoal', goalId: id }));
    same(JSON.stringify((await last.ask(JSON.stringify({ do: 'readGoal', goalId: id }))).value), expected, 'The two read the shared folder in another way');
    readings.push(expected);
  }
  const found = new Set(readings.flatMap(text => [...text.matchAll(/"clientRequestId":"(post-[^"]+)"/g)].map(match => match[1])));
  assert.deepEqual([...posted].filter(id => !found.has(id)), [], 'Confirmed posts are gone.');
  console.log(`ok - ${posted.size} posts and ${claims} claims by both versions at once, with ${killed} killed and ${waited} that waited too long: none is gone`);
  rmSync(root, { recursive: true, force: true });
} catch (error) {
  console.error(`Seed ${seed}. The folders are in ${root}`);
  console.error((error as Error).stack!.slice(0, 8000));
  process.exitCode = 1;
} finally { for (const driver of drivers) driver.child.kill(); }
process.exit();
