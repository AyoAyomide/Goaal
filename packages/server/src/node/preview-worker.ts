// Private detached worker. preview.ts starts this process and saves its control token.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { AppHandler } from './app-server.ts';
import type { JsonEvents } from './json-events.ts';
import { statePath } from './preview.ts';
import type { PreviewState, WorkerConfig, WorkerMessage } from './preview.ts';
import { answerNode, createEnv } from './api.ts';
import { answerCommand } from './commands.ts';
import { answerMcp } from './mcp.ts';
import { COMMANDS_VERSION } from '../constants/index.ts';
import { readSettings } from '../config.ts';
import { createUsers } from './databases.ts';
import { createAppHandler } from './app-server.ts';
import { createJsonEvents } from './json-events.ts';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import { createShares, startShareWatcher } from './share-sync.ts';
import { VERSION } from './version.ts';

// The first message of startPreview in preview.ts. Not an argument: other users of this computer can read those.
const { directory, port, anyPort, distDirectory, token } = await new Promise<WorkerConfig>(resolve => { process.once('message', message => resolve(message as WorkerConfig)); });
const settings = readSettings(process.env);
const env = createEnv(directory);
// With sign-in, each person has their own goals. The ones of this computer are left alone.
const users = settings.signIn && createUsers(directory, settings);
const NEEDS_SIGN_IN = 'This Goaal server needs sign-in. The goaal command can\'t sign in yet.';
let committed = false;
let handler: AppHandler | undefined;
let state: Omit<PreviewState, 'token'> | undefined;
let stopping = false;
let events: JsonEvents | undefined;
let shareWatcher: ReturnType<typeof startShareWatcher> | undefined;
const server = createServer((req, res) => {
  const path = req.url?.split('?')[0];
  if (path?.startsWith('/api/goaal/')) {
    // Requests arrive only after listening, when state is set.
    if (req.headers.host !== `127.0.0.1:${state!.port}` || req.headers.origin ||
        req.headers.authorization !== `Bearer ${token}`) {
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
      void answerNode(req, res, request => answerCommand(env, request));
    } else if (path === '/api/goaal/mcp' && req.method === 'POST') {
      void answerNode(req, res, request => answerMcp(env, request));
    } else res.writeHead(404).end();
    return;
  }
  handler!(req, res);
});

function shutdown() {
  if (stopping) return;
  stopping = true;
  void shareWatcher?.stop();
  events?.close();
  server.close(() => users?.close());
  // Let current writes finish, but do not let idle or stalled clients block shutdown.
  setTimeout(() => server.closeAllConnections(), 2000).unref();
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
  if (!users) events = await createJsonEvents(directory);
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
  handler = createAppHandler({ settings, users, directory, port: state.port, distDirectory, events });
  // Started with an IPC channel by startPreview.
  process.send!({ type: 'ready', state } satisfies WorkerMessage);
  // Keep shared goals in sync with the relay while the app runs: over a WebSocket per share
  // when the relay supports it, otherwise by polling every few seconds.
  if (settings.backgroundSync && !users) shareWatcher = startShareWatcher(createShares(createWorkspaceRepository(directory)), {
    onError: message => console.error('Shared goal sync failed:', message),
  });
  // Push local edits to socket relays right away instead of waiting for the next check.
  events?.on('tick', () => { void shareWatcher?.localChange(); });
} catch (error) {
  events?.close();
  const message = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Try goaal start --port ${port < 65535 ? port + 1 : 4317}.`
    : (error as Error).message;
  console.error(message);
  if (process.connected) process.send!({ type: 'error', error: message } satisfies WorkerMessage, () => process.disconnect());
  process.exitCode = 1;
}
