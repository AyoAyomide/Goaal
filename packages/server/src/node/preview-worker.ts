// Private detached worker. preview.ts starts this process and saves its control token.
import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { AppHandler } from './app-server.ts';
import type { Env } from '../types/_interface.ts';
import type { JsonEvents } from './json-events.ts';
import { statePath } from './preview.ts';
import type { PreviewState, WorkerConfig, WorkerMessage } from './preview.ts';
import { answerNode, createEnv } from './api.ts';
import { answerCommand } from '../tools/commands.ts';
import { answerMcp } from '../tools/mcp.ts';
import { attachBytesToTask } from '../tools/attachment-tools.ts';
import type { CreateUploadResult } from '../tools/attachment-tools.ts';
import { createUploadTicketStore } from '../models/upload-tickets.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import Echo from '../helpers/@response.ts';
import { formatBytes } from '../shared/attachments.ts';
import RefusedError from '../errors/refusedError.ts';
import { COMMANDS_VERSION } from '../constants/index.ts';
import { readSettings } from '../config.ts';
import { createUsers } from './databases.ts';
import { createAppHandler } from './app-server.ts';
import { createJsonEvents } from './json-events.ts';
import { createOwnGoals } from './own-goals.ts';
import type { OwnGoals } from './own-goals.ts';
import { openShares } from './share-file.ts';
import { startShareWatcher } from './share-watcher.ts';
import { VERSION } from './version.ts';

// The first message of startPreview in preview.ts. Not an argument: other users of this computer can read those.
const { directory, port, anyPort, distDirectory, token } = await new Promise<WorkerConfig>(resolve => { process.once('message', message => resolve(message as WorkerConfig)); });
const settings = readSettings(process.env);
// With sign-in, each person has their own goals. The ones of this computer are left alone.
const users = settings.signIn && createUsers(directory, settings);
let goals: OwnGoals | undefined;
let env: Env | undefined;
const NEEDS_SIGN_IN = 'This Goaal server needs sign-in. Connect to it with: goaal auth login --server <its address>';
let committed = false;
let handler: AppHandler | undefined;
let state: Omit<PreviewState, 'token'> | undefined;
let stopping = false;
let answering = 0;
let events: JsonEvents | undefined;
let shareWatcher: ReturnType<typeof startShareWatcher> | undefined;

// What the server logs while it runs a command, such as a damaged file that it left out, is also for the
// person who typed the command. The rest only goes to preview.log.
const said = new AsyncLocalStorage<string[]>();
const log = console.error;
console.error = (...parts: unknown[]) => {
  log(...parts);
  said.getStore()?.push(parts.map(String).join(' '));
};
const answerAloud = (request: Request): Promise<Response> => {
  const warnings: string[] = [];
  return said.run(warnings, async () => {
    const answer = await answerCommand(localToolEnv(), request);
    return Response.json({ ...answer, notes: [...answer.notes, ...warnings] });
  });
};

const uploadTickets = createUploadTicketStore();
const localCreateUpload = ({ targetId, name, addedBy, maxFileBytes }: { targetId: string; name: string; addedBy?: string; maxFileBytes: number }): CreateUploadResult => {
  const { token: ticketToken, expiresAt } = uploadTickets.create({ workspaceId: 'local', targetId, name, addedBy, maxFileBytes });
  return { uploadUrl: `http://127.0.0.1:${state!.port}/api/attachments/upload/${ticketToken}`, expiresAt: new Date(expiresAt).toISOString(), maxBytes: maxFileBytes };
};
const localToolEnv = () => ({ ...env!, createUpload: localCreateUpload });

const UPLOAD_PREFIX = '/api/attachments/upload/';
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLoopback = (address: string | undefined): boolean => Boolean(address && LOOPBACK_ADDRESSES.has(address));
function validBearer(header: string | undefined, expected: string): boolean {
  if (!header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = createServer((req, res) => {
  const path = req.url?.split('?')[0];
  const isControl = path === '/api/goaal/status' || path === '/api/goaal/stop';
  if (stopping && !isControl) {
    res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }).end(JSON.stringify({ error: 'Goaal is stopping.' }));
    return;
  }
  // Listeners stay connected for as long as they like.
  if (!isControl && path !== '/api/events') {
    answering++;
    res.once('close', () => { answering--; });
  }
  if (path?.startsWith('/api/goaal/')) {
    // Requests arrive only after listening, when state is set.
    if (!isLoopback(req.socket.remoteAddress) || req.headers.host !== `127.0.0.1:${state!.port}` || req.headers.origin ||
        !validBearer(req.headers.authorization, token)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (path === '/api/goaal/status' && req.method === 'GET') {
      res.end(JSON.stringify({ app: 'goaal', version: VERSION, commands: COMMANDS_VERSION, ...state }));
    } else if (path === '/api/goaal/stop' && req.method === 'POST') {
      res.end(JSON.stringify({ stopping: true }), shutdown);
    } else if (users && path === '/api/goaal/call') {
      res.end(JSON.stringify({ error: NEEDS_SIGN_IN, notes: [] }));
    } else if (users && path === '/api/goaal/mcp') {
      res.writeHead(403).end(JSON.stringify({ error: { message: NEEDS_SIGN_IN } }));
    } else if (path === '/api/goaal/call' && req.method === 'POST') {
      void answerNode(req, res, answerAloud);
    } else if (path === '/api/goaal/mcp' && req.method === 'POST') {
      void answerNode(req, res, request => answerMcp(localToolEnv(), request, VERSION));
    } else res.writeHead(404).end();
    return;
  }
  if (!users && path?.startsWith(UPLOAD_PREFIX) && req.method === 'PUT') {
    if (req.headers.host !== `127.0.0.1:${state!.port}` || req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    const ticketToken = path.slice(UPLOAD_PREFIX.length);
    void answerNode(req, res, async request => {
      const ticket = uploadTickets.consume(ticketToken);
      if (!ticket) return Echo.Error(404, 'This upload link has expired or was already used.');
      const bytes = await readBytes(request, ticket.maxFileBytes);
      if (!bytes) return Echo.Error(413, `File is too large (${formatBytes(ticket.maxFileBytes)} maximum).`);
      try {
        return Echo.Passed(await attachBytesToTask(env!.repository, { targetId: ticket.targetId, name: ticket.name, bytes, addedBy: ticket.addedBy, maxFileBytes: ticket.maxFileBytes }));
      } catch (error) {
        if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
        return Echo.Error(400, error instanceof Error ? error.message : 'Could not attach file.');
      }
    });
    return;
  }
  handler!(req, res);
});

// Whoever stops Goaal waits until it no longer answers, and may then copy the data folder. So it stops
// answering last, after the databases are closed.
async function finish(): Promise<void> {
  events?.close();
  // A sync that runs may still save.
  await shareWatcher?.stop();
  // Let current writes finish, but do not let idle or stalled clients block shutdown.
  for (const end = Date.now() + 2000; answering && Date.now() < end;) await delay(20);
  users?.close();
  goals?.close();
}
function shutdown() {
  if (stopping) return;
  stopping = true;
  void finish().catch(error => console.error('Could not stop cleanly:', (error as Error).message)).finally(() => {
    server.close();
    // Its last answers are short.
    setTimeout(() => server.closeAllConnections(), 500).unref();
  });
}

// Without its preview.json nobody can find or stop this server: the data folder was removed, or another
// server took over. Looks twice, so that a moment without the file is no reason to end.
let misses = 0;
async function endWhenLost(): Promise<void> {
  const saved = await readFile(statePath(directory), 'utf8').catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? '' : token);
  misses = saved.includes(token) ? 0 : misses + 1;
  if (misses === 2) shutdown();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', message => {
  if ((message as WorkerMessage).type !== 'commit') return;
  committed = true;
  setInterval(() => { void endWhenLost(); }, 5000).unref();
});
process.on('disconnect', () => { if (!committed) shutdown(); });

try {
  const notes: string[] = [];
  if (!users) {
    // Later ones go to whoever asked: see answerAloud.
    const say = (message: string): void => { notes.push(message); console.error(message); };
    goals = createOwnGoals(directory, {
      settings, say,
      // A move that failed is tried again later. Then nobody waits for the start anymore.
      onMove() { if (process.connected) process.send!({ type: 'moving' } satisfies WorkerMessage); },
    });
    // Goaal starts anyway: then every question about the goals is answered with what is wrong.
    await goals.open().catch(error => say((error as Error).message));
    env = createEnv(goals);
    events = await createJsonEvents(goals);
  }
  const listen = async (wanted: number): Promise<void> => {
    // On a Mac, 0.0.0.0 can take a port that another program has on 127.0.0.1. That one would then answer
    // this computer's requests. So first see if the port is free there.
    if (settings.host !== '127.0.0.1' && wanted) {
      const probe = createServer().listen(wanted, '127.0.0.1');
      await once(probe, 'listening');
      await new Promise(done => probe.close(done));
    }
    server.listen(wanted, settings.host);
    await once(server, 'listening');
  };
  await listen(port).catch(error => {
    if (!anyPort || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    return listen(0);
  });
  state = { pid: process.pid, port: (server.address() as AddressInfo).port, directory, startedAt: new Date().toISOString() };
  handler = createAppHandler({ settings, users, goals, port: state.port, distDirectory, events });
  handler.serveSockets(server);
  // Started with an IPC channel by startPreview.
  process.send!({ type: 'ready', state, notes } satisfies WorkerMessage);
  // Keep shared goals in sync with the relay while the app runs: over a WebSocket per share
  // when the relay supports it, otherwise by polling every few seconds.
  if (settings.backgroundSync && goals) shareWatcher = startShareWatcher(openShares(goals), {
    onError: message => console.error('Shared goal sync failed:', message),
  });
  // Push local edits to socket relays right away instead of waiting for the next check.
  events?.on('tick', () => { void shareWatcher?.localChange(); });
} catch (error) {
  events?.close();
  goals?.close();
  const message = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Try goaal start --port ${port < 65535 ? port + 1 : 4317}.`
    : (error as Error).message;
  console.error(message);
  if (process.connected) process.send!({ type: 'error', error: message } satisfies WorkerMessage, () => process.disconnect());
  process.exitCode = 1;
}
