import { isPaired } from './trusted-requests.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { createWorkspaceRepository, validWorkspace } from './workspace-repository.ts';
import type { WorkspaceChanges } from './workspace-repository.ts';
import { imageMime, MAX_IMAGE_BYTES, MAX_WORKSPACE_BYTES, SHA256_PATTERN } from '../../app/src/attachments.ts';

const ATTACHMENT_PATH = /^\/api\/attachments(?:\/([^/]*))?$/;

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => unknown;

export interface WorkspaceStoreOptions {
  // The data folder; defaults to GOAAL_DATA_DIR or the standard location.
  directory?: string;
}

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

// Connect-style handler for /api/workspace and /api/attachments, shared by Vite and the MCP app server.
export function createWorkspaceMiddleware({ directory }: WorkspaceStoreOptions = {}): { middleware: Middleware; dataDirectory: string } {
  const repository = createWorkspaceRepository(directory);
  let queue: Promise<void> = Promise.resolve();

  function reply(res: ServerResponse, status: number, value: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  // The workspace is shared by users of this server. Reject writes from other sites,
  // except the paired hosted Goaal site.
  const crossSite = (req: IncomingMessage): boolean => {
    if (isPaired(req)) return false;
    const origin = req.headers.origin;
    try { return Boolean(origin) && new URL(origin!).host !== req.headers.host; }
    catch { return true; }
  };

  async function handleAttachment(req: IncomingMessage, res: ServerResponse, sha256: string | undefined): Promise<unknown> {
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!SHA256_PATTERN.test(sha256 || '')) return reply(res, 404, { error: 'Image not found.' });
        let bytes: Buffer;
        // SHA256_PATTERN matched, so sha256 is set.
        try { bytes = await repository.attachments.read(sha256!); }
        catch { return reply(res, 404, { error: 'Image not found.' }); }
        res.writeHead(200, {
          'Content-Type': imageMime(bytes) || 'application/octet-stream',
          'Content-Length': bytes.length,
          // The name is the content hash, so a stored image never changes.
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }
      if (req.method !== 'POST' || sha256 !== undefined) return reply(res, 405, { error: 'Use POST /api/attachments or GET /api/attachments/<sha256>.' });
      if (crossSite(req)) return reply(res, 403, { error: 'Origin not allowed.' });
      if (req.headers['content-type'] !== 'application/octet-stream') return reply(res, 415, { error: 'Send image bytes as application/octet-stream.' });
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) {
        length += chunk.length;
        if (length > MAX_IMAGE_BYTES) return reply(res, 413, { error: 'Image is too large (1 MB maximum).' });
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (!imageMime(bytes)) return reply(res, 400, { error: 'Unsupported image. Use PNG, JPEG, GIF, or WebP.' });
      reply(res, 200, { sha256: await repository.attachments.save(bytes), size: bytes.length });
    } catch (error) {
      console.error('Attachment storage failed:', error);
      reply(res, 500, { error: 'Could not read or save the image.' });
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method === 'GET') return reply(res, 200, await repository.read());
      if (req.method !== 'PUT') return reply(res, 405, { error: 'Use GET or PUT.' });
      if (crossSite(req)) return reply(res, 403, { error: 'Origin not allowed.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'JSON required.' });
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) {
        length += chunk.length;
        if (length > MAX_WORKSPACE_BYTES) return reply(res, 413, { error: 'Workspace exceeds 32 MB.' });
        chunks.push(chunk);
      }
      let body: { [key: string]: unknown } | null | undefined;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return reply(res, 400, { error: 'Invalid JSON.' }); }
      if (!isSafeInteger(body?.revision) || !validWorkspace(body?.workspace)) {
        return reply(res, 400, { error: 'Invalid workspace.' });
      }
      // Optional `changes` ({ goals: [ids], order }) lets a save from an older revision
      // succeed when nobody else changed those goals.
      const { conflict, saved } = await repository.compareAndSwap(body.revision, body.workspace, body.changes as WorkspaceChanges | null | undefined);
      reply(res, conflict ? 409 : 200, saved);
    } catch (error) {
      const message = (error as Error).message;
      if (/exceeds 5 MB/.test(message)) return reply(res, 413, { error: message });
      console.error('Workspace storage failed:', error);
      reply(res, 500, { error: 'Could not read or save the workspace file.' });
    }
  }

  function middleware(req: IncomingMessage, res: ServerResponse, next: () => void): unknown {
    const path = req.url?.split('?')[0];
    const attachment = path?.match(ATTACHMENT_PATH);
    // Uploads are content-addressed and never change the workspace, so they skip the write queue.
    if (attachment) return handleAttachment(req, res, attachment[1]);
    if (path !== '/api/workspace') return next();
    // Serialize reads and writes so simultaneous clients cannot overwrite a revision.
    queue = queue.then(() => handle(req, res)).catch(error => console.error(error));
  }

  return { middleware, dataDirectory: repository.directory };
}

export function workspaceStore({ directory }: WorkspaceStoreOptions = {}): Plugin {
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
