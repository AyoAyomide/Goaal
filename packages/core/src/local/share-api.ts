// /api/shares for the web app: list shared goals, share, join, stop, and leave.
// The host can also list the people who joined ('members') and remove one ('remove').
// Same-origin only, like the workspace API; share codes include keys, so they are never cached.
import { isPaired } from './trusted-requests.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import { createShares } from './share-sync.ts';

const MAX_BODY = 16 * 1024;

export function createShareApi({ directory }: { directory?: string }) {
  const shares = createShares(createWorkspaceRepository(directory));

  function reply(res: ServerResponse, status: number, value: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(value));
  }

  const crossSite = (req: IncomingMessage): boolean => {
    if (isPaired(req)) return false;
    const origin = req.headers.origin;
    try { return !!origin && new URL(origin).host !== req.headers.host; }
    catch { return true; }
  };

  // A relay that cannot be reached makes fetch throw a TypeError ("fetch failed") or time out.
  // Say that in plain words instead.
  async function reachRelay<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) {
      const { name, message } = error as Error;
      const offline = (name === 'TypeError' && message === 'fetch failed') || name === 'TimeoutError' || name === 'AbortError';
      if (offline) throw new Error('The relay cannot be reached. Check your connection and try again.');
      throw error;
    }
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method === 'GET') return reply(res, 200, await shares.status());
      if (req.method !== 'POST') return reply(res, 405, { error: 'Use GET or POST.' });
      if (crossSite(req)) return reply(res, 403, { error: 'Origin not allowed.' });
      if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'JSON required.' });
      let length = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > MAX_BODY) return reply(res, 413, { error: 'Request too large.' });
        chunks.push(chunk);
      }
      // A body that is not an object fails below and is answered with 400, as before.
      let body: Record<string, unknown>;
      try { body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>; }
      catch { return reply(res, 400, { error: 'Invalid JSON.' }); }
      const text = (value: unknown): string => (typeof value === 'string' && value.length <= 4096 ? value : '');
      if (body.action === 'create') return reply(res, 200, await shares.share(text(body.tabId), text(body.relay) || undefined, { chats: body.chats !== false }));
      if (body.action === 'chats') {
        if (typeof body.on !== 'boolean') return reply(res, 400, { error: 'Say whether chats are shared: on true or false.' });
        return reply(res, 200, await shares.setChats(text(body.tabId), body.on));
      }
      if (body.action === 'join') return reply(res, 200, await reachRelay(() => shares.join(text(body.code) || text(body.link), body.profile)));
      if (body.action === 'profile') return reply(res, 200, await reachRelay(() => shares.updateProfile(text(body.tabId), body.profile)));
      if (body.action === 'stop') return reply(res, 200, await shares.stop(text(body.tabId)));
      if (body.action === 'leave') return reply(res, 200, await shares.leave(text(body.tabId)));
      if (body.action === 'members') return reply(res, 200, await reachRelay(() => shares.members(text(body.tabId))));
      if (body.action === 'remove') {
        if (!text(body.memberId)) return reply(res, 400, { error: 'Say which person to remove.' });
        return reply(res, 200, await reachRelay(() => shares.remove(text(body.tabId), text(body.memberId))));
      }
      if (body.action === 'dismiss') return reply(res, 200, await shares.dismissNotices());
      return reply(res, 400, { error: 'Unknown action.' });
    } catch (error) {
      reply(res, 400, { error: (error as Error).message });
    }
  };
}
