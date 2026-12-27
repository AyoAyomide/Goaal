import { EventEmitter } from 'node:events';
import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MESSAGES_FILE, STATUS_FILE } from '../models/chat-files.ts';
import { GOALS_FOLDER } from '../models/workspace-repository.ts';

// workspace.json is touched with every goal edit (see goal-store.ts); the other two are in each goal's folder, and their
// ticks name the goal.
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

// Watch the directory, not the file inode: repository saves replace files atomically.
export async function createJsonEvents(directory: string): Promise<JsonEvents> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // handle and close are added below.
  const events = new EventEmitter() as JsonEvents;
  const bootId = randomUUID();
  const signatures = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();
  const clients = new Set<ServerResponse>();
  const history: JsonEvent[] = [];
  let sequence = 0;
  let closed = false;
  let watcher: FSWatcher | undefined;

  // Every watched file that could exist now, as paths inside the data folder.
  async function watchedPaths(): Promise<string[]> {
    const goals = await readdir(join(directory, GOALS_FOLDER), { withFileTypes: true }).catch(() => []);
    return ['workspace.json', ...goals.filter(entry => entry.isDirectory())
      .flatMap(entry => [STATUS_FILE, MESSAGES_FILE].map(name => join(GOALS_FOLDER, entry.name, name)))];
  }

  async function signature(file: string): Promise<string | null> {
    try {
      const info = await stat(join(directory, file), { bigint: true });
      return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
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

  async function inspect(path: string): Promise<void> {
    const file = basename(path);
    const goal = file === path ? {} : { goalId: basename(dirname(path)) };
    try {
      const next = await signature(path);
      const previous = signatures.get(path) ?? null;
      if (next === null) signatures.delete(path);
      else signatures.set(path, next);
      if (previous !== next) publish('tick', { file, ...goal, change: next === null ? 'deleted' : previous === null ? 'created' : 'updated' });
    } catch {
      publish('reset', { reason: 'file_unreadable', file, ...goal });
    }
  }

  // Looks at every watched file, including ones that are gone. Runs one at a time.
  function inspectAll(): Promise<void> {
    return running = running.then(async () => {
      if (closed) return;
      for (const path of new Set([...await watchedPaths(), ...signatures.keys()])) await inspect(path);
    }).catch(() => {});
  }

  function schedule(): void {
    timer ??= setTimeout(() => {
      timer = undefined;
      void inspectAll();
    }, 50);
  }

  for (const path of await watchedPaths()) {
    const current = await signature(path);
    if (current !== null) signatures.set(path, current);
  }
  try {
    // Goal folders come and go, so watch the whole data folder.
    watcher = watch(directory, { persistent: false, recursive: true }, schedule);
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
