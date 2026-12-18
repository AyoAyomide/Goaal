import { EventEmitter } from 'node:events';
import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const WATCHED_JSON_FILES = ['workspace.json', 'chats.json'];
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
  const signatures = new Map<string, string | null>();
  const timers = new Map<string, NodeJS.Timeout>();
  const clients = new Set<ServerResponse>();
  const history: JsonEvent[] = [];
  let sequence = 0;
  let closed = false;
  let polling = false;
  let watcher: FSWatcher | undefined;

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

  async function inspect(file: string, written = false): Promise<void> {
    try {
      const next = await signature(file);
      const previous = signatures.get(file);
      signatures.set(file, next);
      if (previous !== next || (written && next !== null)) {
        publish('tick', { file, change: next === null ? 'deleted' : previous === null ? 'created' : 'updated' });
      }
    } catch {
      publish('reset', { reason: 'file_unreadable', file });
    }
  }

  function schedule(file: string): void {
    clearTimeout(timers.get(file));
    timers.set(file, setTimeout(() => {
      timers.delete(file);
      void inspect(file, true);
    }, 50));
  }

  for (const file of WATCHED_JSON_FILES) signatures.set(file, await signature(file));
  try {
    watcher = watch(directory, { persistent: false }, (kind, name) => {
      for (const file of WATCHED_JSON_FILES) if (!name || String(name) === file) schedule(file);
    });
    watcher.on('error', () => {
      watcher!.close();
      publish('reset', { reason: 'watcher_unavailable' });
    });
  } catch { /* Polling below also supports systems where native watching is unavailable. */ }

  const poll = setInterval(async () => {
    if (polling || closed) return;
    polling = true;
    try { for (const file of WATCHED_JSON_FILES) await inspect(file); }
    finally { polling = false; }
  }, 1000);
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
    for (const timer of timers.values()) clearTimeout(timer);
    for (const client of clients) client.end();
    clients.clear();
    events.removeAllListeners();
  };
  return events;
}
