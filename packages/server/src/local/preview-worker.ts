// Private detached worker. The CLI starts this process and saves its control token.
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { AppHandler } from './app-server.ts';
import type { JsonEvents } from './json-events.ts';
import type { PreviewState, WorkerMessage } from './preview.ts';
import { createAppHandler } from './app-server.ts';
import { createJsonEvents } from './json-events.ts';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import { createShares, startShareWatcher } from './share-sync.ts';
import { VERSION } from './version.ts';

// Written by startPreview in preview.ts, always as the last argument (the binary puts a marker before it).
const { directory, port, distDirectory, token }: { directory: string; port: number; distDirectory: string; token: string } = JSON.parse(process.argv.at(-1)!);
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
      res.end(JSON.stringify({ app: 'goaal', version: VERSION, ...state }));
    } else if (path === '/api/goaal/stop' && req.method === 'POST') {
      res.end(JSON.stringify({ stopping: true }), shutdown);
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
  server.close();
  // Let current writes finish, but do not let idle or stalled clients block shutdown.
  setTimeout(() => server.closeAllConnections(), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', message => { if ((message as WorkerMessage).type === 'commit') committed = true; });
process.on('disconnect', () => { if (!committed) shutdown(); });

try {
  events = await createJsonEvents(directory);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  state = { pid: process.pid, port: (server.address() as AddressInfo).port, directory, startedAt: new Date().toISOString() };
  handler = createAppHandler({ directory, port: state.port, distDirectory, events });
  // Started with an IPC channel by startPreview.
  process.send!({ type: 'ready', state } satisfies WorkerMessage);
  // Keep shared goals in sync with the relay while the app runs: over a WebSocket per share
  // when the relay supports it, otherwise by polling every few seconds.
  shareWatcher = startShareWatcher(createShares(createWorkspaceRepository(directory)), {
    onError: message => console.error('Shared goal sync failed:', message),
  });
  // Push local edits to socket relays right away instead of waiting for the next check.
  events.on('tick', () => { void shareWatcher?.localChange(); });
} catch (error) {
  events?.close();
  const message = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Try goaal start --port ${port < 65535 ? port + 1 : 4317}.`
    : (error as Error).message;
  console.error(message);
  if (process.connected) process.send!({ type: 'error', error: message } satisfies WorkerMessage, () => process.disconnect());
  process.exitCode = 1;
}
