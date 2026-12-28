// Runs the /api routes (routes/) on this computer: makes what they work on from the data folder,
// and turns Node's requests and answers into the standard ones the routes use.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createChatRepository } from '../models/chat-repository.ts';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import errorHandler from '../errors/errorHandler.ts';
import type { Router } from '../routes/router.ts';
import type { Caller, Env } from '../types/_interface.ts';
import { API_VERSION, createSettings } from './settings.ts';
import { createShares } from './share-sync.ts';
import { VERSION } from './version.ts';

export function createEnv(directory?: string): Env {
  const repository = createWorkspaceRepository(directory);
  let shares: Env['shares'] | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    repository,
    chats: createChatRepository(repository.directory),
    get shares() { return shares ??= createShares(repository); },
    settings: createSettings(repository.directory),
    version: VERSION,
    apiVersion: API_VERSION,
    inOrder(action) {
      const result = queue.then(action);
      queue = result.catch(() => {});
      return result;
    },
  };
}

// Reads the body only when a route asks for it. Stopping early drops the rest and keeps the
// connection, so that the answer (such as "too large") still arrives.
function bodyOf(req: IncomingMessage): ReadableStream<Uint8Array> {
  let onData: ((chunk: Buffer) => void) | undefined;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!onData) {
        onData = chunk => { controller.enqueue(chunk); req.pause(); };
        req.on('data', onData);
        req.once('end', () => { if (onData) controller.close(); });
        req.once('error', error => controller.error(error));
        req.once('close', () => { if (!req.complete) controller.error(new Error('The request was cut off.')); });
      }
      req.resume();
    },
    cancel() {
      req.off('data', onData!);
      onData = undefined;
      req.resume();
    },
  }, { highWaterMark: 0 });
}

function toRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) for (const item of [value ?? []].flat()) headers.append(name, item);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  // `duplex` is needed for a stream, and missing from the types.
  const options: RequestInit & { duplex: 'half' } = { method: req.method, headers, duplex: 'half', ...(hasBody ? { body: bodyOf(req) } : {}) };
  // The host was checked by the server; the routes only use the path.
  return new Request(new URL(req.url!, 'http://localhost'), options);
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const body = response.body && Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(body ?? undefined);
}

export type Api = (req: IncomingMessage, res: ServerResponse, caller: Caller) => Promise<void>;

export const createApi = (router: Router, env: Env): Api => async (req, res, caller) => {
  let response: Response;
  try { response = await router.handle(toRequest(req), env, caller); }
  catch (error) { response = errorHandler(error, 'api'); }
  await send(res, response);
};
