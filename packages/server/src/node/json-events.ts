import { EventEmitter } from 'node:events';
import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { MESSAGES_FILE, STATUS_FILE } from '../models/chat-files.ts';
import { taskNeeds } from '../models/chat-team.ts';
import { taskStates } from '../shared/task-state.ts';
import type { TaskState } from '../shared/task-state.ts';
import { personLabel } from '../shared/task-people.ts';
import type { GoalNode } from '../shared/types.ts';
import type { OwnGoals } from './own-goals.ts';

// Files of Goaal 1.4 or older. They are now all goals, and the work and the messages of one goal, in the
// database. The ticks of the last two name the goal. The names stay, because agents listen for them.
export const WATCHED_JSON_FILES = ['workspace.json', STATUS_FILE, MESSAGES_FILE];
const HISTORY_LIMIT = 128;

// One server-sent event: `tick` when a watched file changes, `reset` when history is lost,
// `ready` on a fresh connection. Extra fields depend on the type.
export interface JsonEvent {
  id: string;
  type: string;
  timestamp: string;
  [key: string]: unknown;
}

// An EventEmitter (emits each event by type) that also serves /api/events.
export interface JsonEvents extends EventEmitter {
  handle(req: IncomingMessage, res: ServerResponse): void;
  close(): void;
}

// Every save adds to a database's log in this folder, also one of another Goaal process.
export async function createJsonEvents(goals: Pick<OwnGoals, 'directory' | 'changes'> & Partial<Pick<OwnGoals, 'repository' | 'chats'>>): Promise<JsonEvents> {
  // handle and close are added below.
  const events = new EventEmitter() as JsonEvents;
  const bootId = randomUUID();
  const signatures = new Map<string, string>();
  const taskStateMap = new Map<string, TaskState>();
  // When the status of each task last changed. Only a new time is a new hand-off: other changes, such as a new chat, leave it.
  const lastStatusAt = new Map<string, string | undefined>();
  let stateSeeded = false;
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();
  const clients = new Set<ServerResponse>();
  const history: JsonEvent[] = [];
  let sequence = 0;
  let closed = false;
  let unreadable = false;
  let watcher: FSWatcher | undefined;

  const latestWorker = (node: GoalNode): string | undefined => {
    const last = [...node.workers ?? []].sort((a, b) => (b.doneAt ?? b.lastAt).localeCompare(a.doneAt ?? a.lastAt))[0];
    return last ? personLabel(last.id) : undefined;
  };

  async function diffTaskStates(emit: boolean): Promise<void> {
    if (!goals.repository) return;
    const { workspace } = await goals.repository.read();
    const seen = new Set<string>();
    for (const tab of workspace?.tabs ?? []) {
      const states = taskStates(tab.tree);
      const walk = (node: GoalNode): void => {
        seen.add(node.id);
        for (const child of node.children ?? []) walk(child);
        const nextState = states.get(node.id) ?? 'open';
        const prevState = taskStateMap.get(node.id);
        taskStateMap.set(node.id, nextState);
        if (emit && prevState !== nextState) {
          const by = latestWorker(node);
          const payload = { goalId: tab.id, taskId: node.id, shortId: node.shortId ?? null, title: node.title, ...(by ? { by } : {}) };
          if (nextState === 'complete') publish('task.completed', payload);
          else if (nextState === 'review') publish('task.review', payload);
          else if (prevState === 'review' && nextState === 'open') publish('task.sent_back', { goalId: tab.id, taskId: node.id, shortId: node.shortId ?? null, title: node.title });
        }
      };
      walk(tab.tree);
    }
    for (const id of [...taskStateMap.keys()]) if (!seen.has(id)) taskStateMap.delete(id);
    stateSeeded = true;
  }

  async function diffHandoffs(goalId: string, emit: boolean): Promise<void> {
    if (!goals.chats) return;
    const [threads, team, { workspace }] = await Promise.all([
      goals.chats.readGoal(goalId),
      goals.chats.readGoalTeam(goalId),
      goals.repository ? goals.repository.read() : Promise.resolve({ workspace: null }),
    ]);
    const shortIds = new Map<string, string | null>();
    const tab = workspace?.tabs.find(item => item.id === goalId);
    const collectIds = (node: GoalNode): void => { shortIds.set(node.id, node.shortId ?? null); node.children?.forEach(collectIds); };
    if (tab) collectIds(tab.tree);
    for (const thread of threads) {
      const isKnown = lastStatusAt.has(thread.taskId);
      const isNew = lastStatusAt.get(thread.taskId) !== thread.statusAt;
      lastStatusAt.set(thread.taskId, thread.statusAt);
      const handedOff = (thread.status === 'ready' || thread.status === 'blocked')
        && Boolean(thread.statusAt)
        && thread.checkpoint.updatedAt === thread.statusAt
        && (isKnown ? isNew : thread.agents.length > 0);
      if (emit && handedOff) {
        const nextAgent = taskNeeds(team, thread.taskId)?.nextAgent ?? null;
        publish('task.handed_off', {
          goalId, taskId: thread.taskId, shortId: shortIds.get(thread.taskId) ?? null, title: thread.title,
          status: thread.status, ...(nextAgent ? { nextAgent } : {}),
        });
      }
    }
  }

  // What there is to watch now, each with a text that changes whenever it does.
  async function current(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    const { revision, chats } = await goals.changes();
    if (revision) found.set('workspace.json', String(revision));
    for (const { goalId, work, messages } of chats) {
      if (work) found.set(`${goalId}/${STATUS_FILE}`, String(work));
      if (messages) found.set(`${goalId}/${MESSAGES_FILE}`, String(messages));
    }
    return found;
  }

  function send(res: ServerResponse, event: JsonEvent): void {
    if (!res.destroyed && !res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) {
      // Slow listeners reconnect and replay; do not grow an unbounded output queue.
      res.destroy();
    }
  }

  function publish(type: string, details: Record<string, unknown>): void {
    if (closed) return;
    const event: JsonEvent = { id: `${bootId}:${++sequence}`, type, timestamp: new Date().toISOString(), ...details };
    history.push(event);
    if (history.length > HISTORY_LIMIT) history.shift();
    for (const client of clients) send(client, event);
    events.emit(type, event);
  }

  // Compares everything with the last look, including what is gone. Runs one at a time.
  function inspectAll(): Promise<void> {
    return running = running.then(async () => {
      if (closed) return;
      const next = await current();
      let workspaceChanged = false;
      const statusGoals: string[] = [];
      for (const key of new Set([...next.keys(), ...signatures.keys()])) {
        const [previous, now] = [signatures.get(key), next.get(key)];
        if (previous === now) continue;
        if (now === undefined) signatures.delete(key);
        else signatures.set(key, now);
        const [goalId, file] = key.includes('/') ? key.split('/') : [undefined, key];
        publish('tick', { file, ...(goalId ? { goalId } : {}), change: now === undefined ? 'deleted' : previous === undefined ? 'created' : 'updated' });
        if (file === 'workspace.json' && now !== undefined) workspaceChanged = true;
        if (file === STATUS_FILE && goalId && now !== undefined) statusGoals.push(goalId);
      }
      if (workspaceChanged) await diffTaskStates(stateSeeded).catch(() => {});
      for (const goalId of statusGoals) await diffHandoffs(goalId, stateSeeded).catch(() => {});
      unreadable = false;
    }).catch(() => {
      // Once, not with every look.
      if (!unreadable) publish('reset', { reason: 'file_unreadable' });
      unreadable = true;
    });
  }

  function schedule(): void {
    timer ??= setTimeout(() => {
      timer = undefined;
      void inspectAll();
    }, 50);
  }

  try {
    for (const [key, value] of await current()) signatures.set(key, value);
    await diffTaskStates(false);
    if (goals.chats) for (const goalId of await goals.chats.goalIds()) await diffHandoffs(goalId, false);
  } catch { /* The first look reports it. */ }
  try {
    watcher = watch(goals.directory, { persistent: false }, schedule);
    watcher.on('error', () => {
      watcher!.close();
      publish('reset', { reason: 'watcher_unavailable' });
    });
  } catch { /* Polling below also supports systems where native watching is unavailable. */ }

  const poll = setInterval(() => void inspectAll(), 1000);
  poll.unref();
  const heartbeat = setInterval(() => {
    for (const client of clients) if (!client.write(': heartbeat\n\n')) client.destroy();
  }, 15000);
  heartbeat.unref();

  events.handle = (req, res) => {
    if (closed) return res.writeHead(503).end();
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return res.writeHead(403).end();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    const cursor = req.headers['last-event-id'];
    const position = history.findIndex(event => event.id === cursor);
    if (cursor && (position >= 0 || (cursor === `${bootId}:0` && sequence <= HISTORY_LIMIT))) {
      for (const event of history.slice(position + 1)) send(res, event);
    } else {
      send(res, {
        id: `${bootId}:${sequence}`, type: cursor ? 'reset' : 'ready',
        timestamp: new Date().toISOString(), files: WATCHED_JSON_FILES,
        ...(cursor ? { reason: 'history_unavailable' } : {}),
      });
    }
    if (!res.destroyed) clients.add(res);
    res.on('close', () => clients.delete(res));
  };

  events.close = () => {
    closed = true;
    watcher?.close();
    clearInterval(poll);
    clearInterval(heartbeat);
    clearTimeout(timer);
    for (const client of clients) client.end();
    clients.clear();
    events.removeAllListeners();
  };
  return events;
}
