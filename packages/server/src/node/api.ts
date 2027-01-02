// Runs the /api routes (routes/) on this computer: gives them what they work on, and turns Node's requests and answers into the standard ones the routes use.
import type { IncomingMessage, ServerResponse } from 'node:http';
import errorHandler from '../errors/errorHandler.ts';
import { bindings } from '../routes/router.ts';
import type { Routes } from '../routes/router.ts';
import type { Caller, Env } from '../types/_interface.ts';
import type { OwnGoals } from './own-goals.ts';
import { API_VERSION, createSettings } from './settings.ts';
import { openShares } from './share-file.ts';
import { VERSION } from './version.ts';

export function createEnv(goals: OwnGoals): Env {
  const { repository, chats, agents } = goals;
  let shares: Env['shares'] | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    repository, chats, agents,
    maxFileBytes: goals.maxFileBytes, messages: goals.messages,
    get shares() { return shares ??= openShares(goals); },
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

export function toRequest(req: IncomingMessage): Request {
  const rawUrl = req.url;
  if (!rawUrl || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
    throw new Error('Invalid request URL.');
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) for (const item of [value ?? []].flat()) headers.append(name, item);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  // `duplex` is needed for a stream, and missing from the types.
  const options: RequestInit & { duplex: 'half' } = { method: req.method, headers, duplex: 'half', ...(hasBody ? { body: bodyOf(req) } : {}) };
  // The host was checked by the server; the routes only use the path.
  return new Request(new URL(rawUrl, 'http://localhost'), options);
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  // The event stream answers by itself: see app-server.ts.
  if (res.headersSent) return;
  const body = response.body && Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(body ?? undefined);
}

// Answers one of Node's requests with a function that takes a standard one, such as a Hono app.
export async function answerNode(req: IncomingMessage, res: ServerResponse, fetch: (request: Request) => Response | Promise<Response>): Promise<void> {
  let request: Request;
  // An address or a method that no browser sends.
  try { request = toRequest(req); }
  catch { res.writeHead(400).end(); return; }
  let response: Response;
  try { response = await fetch(request); }
  catch (error) { response = errorHandler(error, 'api'); }
  await send(res, response);
}

export type Api = (req: IncomingMessage, res: ServerResponse, caller: Caller) => Promise<void>;

export const createApi = (routes: Routes, env: Env): Api => (req, res, caller) =>
  answerNode(req, res, request => routes.fetch(request, bindings(env, caller)));
