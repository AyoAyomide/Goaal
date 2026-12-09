// Private detached worker. The CLI starts this process and saves its control token.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createAppHandler } from './app-server.js';
import { createJsonEvents } from './json-events.js';

const { directory, port, distDirectory, token } = JSON.parse(process.argv[2]);
let committed = false;
let handler;
let state;
let stopping = false;
let events;
const server = createServer((req, res) => {
  const path = req.url?.split('?')[0];
  if (path?.startsWith('/api/goaal/')) {
    if (req.headers.host !== `127.0.0.1:${state.port}` || req.headers.origin ||
        req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (path === '/api/goaal/status' && req.method === 'GET') {
      res.end(JSON.stringify({ app: 'goaal', ...state }));
    } else if (path === '/api/goaal/stop' && req.method === 'POST') {
      res.end(JSON.stringify({ stopping: true }), shutdown);
    } else res.writeHead(404).end();
    return;
  }
  handler(req, res);
});

function shutdown() {
  if (stopping) return;
  stopping = true;
  events?.close();
  server.close();
  // Let current writes finish, but do not let idle or stalled clients block shutdown.
  setTimeout(() => server.closeAllConnections(), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', message => { if (message.type === 'commit') committed = true; });
process.on('disconnect', () => { if (!committed) shutdown(); });

try {
  events = await createJsonEvents(directory);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  state = { pid: process.pid, port: server.address().port, directory, startedAt: new Date().toISOString() };
  handler = createAppHandler({ directory, port: state.port, distDirectory, events });
  process.send({ type: 'ready', state });
} catch (error) {
  events?.close();
  const message = error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Try goaal start --port ${port < 65535 ? port + 1 : 4173}.`
    : error.message;
  console.error(message);
  if (process.connected) process.send({ type: 'error', error: message }, () => process.disconnect());
  process.exitCode = 1;
}
