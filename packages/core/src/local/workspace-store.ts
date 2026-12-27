import { isPaired } from './trusted-requests.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { createWorkspaceRepository, validWorkspace } from '../models/workspace-repository.ts';
import type { WorkspaceChanges } from '../models/workspace-repository.ts';
import { createChatRepository } from '../models/chat-repository.ts';
import { reopenChat } from '../tools/chat-tools.ts';
import { chatAgents, emptyTeam, missingSkills, onCallView, taskNeeds, teamRevision } from '../models/chat-team.ts';
import { isSafeId } from '../shared/short-ids.ts';
import { imageMime, MAX_IMAGE_BYTES, MAX_WORKSPACE_BYTES, SHA256_PATTERN } from '../shared/attachments.ts';
import { memberOf, startedByMember, statusView } from '../models/chat-shared.ts';
import { parseMemberAuthor } from '../shared/agent-identity.ts';
import { usesReview } from '../shared/task-state.ts';
import type { ChatHistory, GoalNode } from '../shared/types.ts';

const ATTACHMENT_PATH = /^\/api\/attachments(?:\/([^/]*))?$/;

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => unknown;

export interface WorkspaceStoreOptions {
  // The data folder; defaults to GOAAL_DATA_DIR or the standard location.
  directory?: string;
}

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

// Connect-style handler for /api/workspace, /api/chats and /api/attachments, shared by Vite and the MCP app server.
export function createWorkspaceMiddleware({ directory }: WorkspaceStoreOptions = {}): { middleware: Middleware; dataDirectory: string } {
  const repository = createWorkspaceRepository(directory);
  const chats = createChatRepository(repository.directory);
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

  // The one chat change the app makes: the user sent a task back from Review, so the agent chat that
  // finished it opens again. The app saves the task itself with the workspace.
  async function handleSendBack(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (crossSite(req)) return reply(res, 403, { error: 'Origin not allowed.' });
    if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'JSON required.' });
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) return reply(res, 413, { error: 'Request too large.' });
    }
    let body: { goalId?: unknown; sendBack?: unknown } | null;
    try { body = JSON.parse(text); } catch { return reply(res, 400, { error: 'Invalid JSON.' }); }
    const { goalId, sendBack } = body ?? {};
    if (!isSafeId(goalId) || !isSafeId(sendBack)) return reply(res, 400, { error: 'Invalid ID.' });
    try {
      const goal = (await repository.read()).workspace?.tabs.find(tab => tab.id === goalId);
      if (!goal || !usesReview(goal.tree)) return reply(res, 409, { error: 'This goal has no review step.' });
      reply(res, 200, { reopened: await reopenChat(chats, goalId, sendBack) });
    } catch (error) {
      console.error('Reopening a chat failed:', error);
      reply(res, 500, { error: 'Could not reopen the chat.' });
    }
  }

  // The chat history of one goal. Agents write chats through the chat tools. Lease
  // IDs (which let an agent act as the chat's owner) and local folder paths are left out.
  async function handleChats(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'POST') return handleSendBack(req, res);
    if (req.method !== 'GET') return reply(res, 405, { error: 'Use GET or POST.' });
    const goalId = new URL(req.url!, 'http://localhost').searchParams.get('goalId');
    if (!goalId) return reply(res, 400, { error: 'goalId is required.' });
    try {
      const threads = isSafeId(goalId) ? await chats.readGoal(goalId) : [];
      const team = isSafeId(goalId) ? await chats.readGoalTeam(goalId) : emptyTeam('none');
      const shared = await chats.readGoalShared(isSafeId(goalId) ? goalId : 'none');
      const tasks = new Set<string>();
      const collect = (node: GoalNode): void => { tasks.add(node.id); node.children?.forEach(collect); };
      for (const tab of (await repository.read()).workspace?.tabs ?? []) if (tab.id === goalId) collect(tab.tree);
      const now = chats.now();
      const history: ChatHistory = {
        // All parts only ever grow, so this changes with every message, change of state, change
        // of the team file, and on-call entry that turns stale or ends.
        revision: threads.reduce((sum, thread) => sum + thread.revision + thread.messages.length, 0) + teamRevision(team, now) + shared.revision,
        threads: threads
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .map(thread => ({
            id: thread.id, taskId: thread.taskId, title: thread.title, status: statusView(thread, shared).status, updatedAt: thread.updatedAt,
            messages: thread.messages.map(({ id, author, type, createdAt, replyTo, body }) => {
              const from = parseMemberAuthor(author.id);
              return { id, author, type, createdAt, replyTo: replyTo ?? null, body, ...(from ? { member: memberOf(shared, from.memberId) } : {}) };
            }),
            needs: taskNeeds(team, thread.taskId)?.needs ?? [],
            missingSkills: missingSkills(team, thread, now),
            agents: chatAgents(team, thread),
            ...(startedByMember(thread) ? { startedBy: memberOf(shared, startedByMember(thread)!) } : {}),
            ...(statusView(thread, shared).needsUserOk ? { needsUserOk: true } : {}),
            ...(shared.tasks.some(task => task.taskId === thread.taskId && task.trimmed) ? { trimmed: true } : {}),
            ...(tasks.has(thread.taskId) ? {} : { taskDeleted: true }),
          })),
        onCall: onCallView(team, now),
      };
      reply(res, 200, history);
    } catch (error) {
      console.error('Chat history failed:', error);
      reply(res, 500, { error: 'Could not read the chats on this computer.' });
    }
  }

  async function handleHistory(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return reply(res, 405, { error: 'Use GET.' });
    if (crossSite(req)) return reply(res, 403, { error: 'Origin not allowed.' });
    const params = new URL(req.url!, 'http://localhost').searchParams;
    const goalId = params.get('goalId');
    const version = params.get('version');
    if (!isSafeId(goalId) || (version !== null && !isSafeId(version))) return reply(res, 400, { error: 'Invalid ID.' });
    try {
      const data = await repository.goalHistory(goalId, version ?? undefined);
      if (!data) return reply(res, 404, { error: 'Goal or version not found.' });
      reply(res, 200, data);
    } catch (error) {
      console.error('Goal history failed:', error);
      reply(res, 500, { error: 'Could not read this goal version.' });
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
      if (body?.restore !== undefined) {
        const restore = body.restore as Record<string, unknown> | null;
        if (!isSafeInteger(body.revision) || !isSafeId(restore?.goalId) || !isSafeId(restore.version)) {
          return reply(res, 400, { error: 'Invalid restore request.' });
        }
        const saved = await repository.restoreGoal(restore.goalId, restore.version, body.revision);
        if (!saved) return reply(res, 409, await repository.read());
        return reply(res, 200, saved);
      }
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
    if (path === '/api/chats') return handleChats(req, res);
    if (path === '/api/goal-history') return handleHistory(req, res);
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
