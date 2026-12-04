import { createWorkspaceRepository, MAX_BYTES, validWorkspace } from './workspace-repository.js';

// Connect-style handler for /api/workspace, shared by Vite and the MCP app server.
export function createWorkspaceMiddleware({ directory } = {}) {
  const repository = createWorkspaceRepository(directory);
  let queue = Promise.resolve();

  function reply(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  async function handle(req, res) {
    try {
      if (req.method === 'GET') return reply(res, 200, await repository.read());
      if (req.method !== 'PUT') return reply(res, 405, { error: 'Use GET or PUT.' });
      // The workspace is shared by users of this server. Reject writes from other sites.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return reply(res, 403, { error: 'Origin not allowed.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'JSON required.' });
      let length = 0;
      const chunks = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > MAX_BYTES) return reply(res, 413, { error: 'Workspace exceeds 5 MB.' });
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return reply(res, 400, { error: 'Invalid JSON.' }); }
      if (!Number.isSafeInteger(body?.revision) || !validWorkspace(body?.workspace)) {
        return reply(res, 400, { error: 'Invalid workspace.' });
      }
      const { conflict, saved } = await repository.compareAndSwap(body.revision, body.workspace);
      reply(res, conflict ? 409 : 200, saved);
    } catch (error) {
      console.error('Workspace storage failed:', error);
      reply(res, 500, { error: 'Could not read or save the workspace file.' });
    }
  }

  function middleware(req, res, next) {
    if (req.url?.split('?')[0] !== '/api/workspace') return next();
    // Serialize reads and writes so simultaneous clients cannot overwrite a revision.
    queue = queue.then(() => handle(req, res)).catch(error => console.error(error));
  }

  return { middleware, dataDirectory: repository.directory };
}

export function workspaceStore({ directory } = {}) {
  const { middleware, dataDirectory } = createWorkspaceMiddleware({ directory });

  return {
    name: 'goal-workspace-storage',
    config() {
      return { server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `${dataDirectory}/**`] } } };
    },
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}
