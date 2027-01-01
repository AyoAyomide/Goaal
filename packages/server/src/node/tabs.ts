// The sockets of open pages on Node.js. A shard accepts one with an answer that names it, and the server
// (preview-worker.ts) then gives it the connection that the page asked with.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { NEWS_PROTOCOL } from '../models/news.ts';
import type { Tab, TabInfo, Tabs } from '../models/news.ts';
import { toRequest } from './api.ts';

const ACCEPTED = 'goaal-socket';
const WAIT = 10_000;
// A page only ever sends one short word.
const MAX_MESSAGE_BYTES = 1024;

export interface NodeTabs extends Tabs { closeAll(): void }
// What a page sent, and that it left.
export interface TabEvents { heard(tab: Tab, text: string): void; closed(info: TabInfo): void }

const accepted = new Map<string, (socket: WebSocket) => void>();

export function createTabs({ heard, closed }: TabEvents): NodeTabs {
  const open = new Map<string, Set<Tab>>();
  const sockets = new Set<WebSocket>();
  return {
    of: workspaceId => [...open.get(workspaceId) ?? []],
    accept(info, hello, opened) {
      const id = randomUUID();
      // Someone who left in between never takes it.
      const timer = setTimeout(() => accepted.delete(id), WAIT).unref();
      accepted.set(id, socket => {
        clearTimeout(timer);
        accepted.delete(id);
        const tab: Tab = {
          info,
          save: next => { tab.info = next; },
          send: text => socket.send(text, () => {}),
          // At once not among the open ones: the other side may never answer.
          close(code, reason) { forget(); socket.close(code, reason); },
        };
        const { workspaceId } = info;
        const forget = (): void => {
          const others = open.get(workspaceId);
          others?.delete(tab);
          if (!others?.size) open.delete(workspaceId);
        };
        if (!open.has(workspaceId)) open.set(workspaceId, new Set());
        open.get(workspaceId)!.add(tab);
        sockets.add(socket);
        socket.on('message', data => {
          const text = String(data);
          if (text === 'ping') socket.send('pong', () => {});
          else heard(tab, text);
        });
        // `close` follows, with the rest.
        socket.on('error', () => {});
        socket.on('close', () => {
          sockets.delete(socket);
          forget();
          closed(tab.info);
        });
        tab.send(hello);
        opened();
      });
      return new Response(null, { status: 204, headers: { [ACCEPTED]: id } });
    },
    closeAll() { for (const socket of sockets) { socket.close(1001, 'Goaal stops'); socket.terminate(); } },
  };
}

// Since something listens for sockets, Node.js gives every request that offers another protocol to it, and stops reading it.
// Java and `curl --http2` offer HTTP/2 like that. They take a usual answer too, so the server gets the request once more, without
// the offer.
function answerAsUsual(server: Server, { method, url, httpVersion, rawHeaders }: IncomingMessage, connection: Duplex, head: Buffer): void {
  const lines = [`${method} ${url} HTTP/${httpVersion}`];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]!;
    let value = rawHeaders[index + 1]!;
    if (['upgrade', 'http2-settings'].includes(name.toLowerCase())) continue;
    if (name.toLowerCase() === 'connection') value = value.split(',').filter(item => !['upgrade', 'http2-settings'].includes(item.trim().toLowerCase())).join(',');
    if (value.trim() || name.toLowerCase() !== 'connection') lines.push(`${name}: ${value}`);
  }
  connection.unshift(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), head]));
  server.emit('connection', connection);
}

// Answers requests for a socket: `fetch` is the app, which checks them like any other request. `isOurs`: for a server that has
// sockets of its own too.
export function serveSockets(server: Server, fetch: (request: Request, req: IncomingMessage) => Promise<Response>, isOurs: (path: string) => boolean = () => true): void {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, handleProtocols: () => NEWS_PROTOCOL });
  async function answer(req: IncomingMessage, connection: Duplex, head: Buffer): Promise<void> {
    const response = await fetch(toRequest(req), req);
    const take = accepted.get(response.headers.get(ACCEPTED) ?? '');
    if (take) return sockets.handleUpgrade(req, connection, head, take);
    const body = Buffer.from(await response.arrayBuffer());
    connection.end(Buffer.concat([Buffer.from(`HTTP/1.1 ${response.status} Refused\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`), body]));
  }
  server.on('upgrade', (req, connection, head) => {
    if (req.headers.upgrade?.toLowerCase() !== 'websocket') return answerAsUsual(server, req, connection, head);
    if (!isOurs(req.url!.split('?')[0]!)) return;
    connection.on('error', () => connection.destroy());
    answer(req, connection, head).catch(() => connection.destroy());
  });
}
