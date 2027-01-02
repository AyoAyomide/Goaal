// Exposes the auth Worker over Node.js node:http.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Readable } from 'node:stream';
import worker from '../index.ts';
import { serviceConfig } from '../constants/config.ts';
import { logger } from '../helpers/@logger.ts';
import type { Env } from '../types/_interface.ts';

const DEFAULT_TRUSTED_PROXIES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

function parseTrustedProxies(raw?: string): Set<string> | '*' {
  const trimmed = raw?.trim();
  if (trimmed === '*') return '*';
  const list = trimmed ? trimmed.split(',').map(ip => ip.trim().toLowerCase()).filter(Boolean) : DEFAULT_TRUSTED_PROXIES;
  const set = new Set<string>();
  for (const ip of list) {
    set.add(ip);
    if (ip.startsWith('::ffff:')) set.add(ip.slice(7));
  }
  return set;
}

function isTrustedProxy(remoteAddress: string | undefined, trusted: Set<string> | '*'): boolean {
  if (trusted === '*') return true;
  if (!remoteAddress) return false;
  const lower = remoteAddress.toLowerCase();
  return trusted.has(lower) || trusted.has(lower.replace(/^::ffff:/, ''));
}

// `addressHeader`: header set by a trusted reverse proxy. Uses the rightmost value so clients cannot spoof it,
// and only trusts the header when the direct TCP peer matches `TRUSTED_PROXIES`.
const addressOf = (request: IncomingMessage, addressHeader: string, trusted: Set<string> | '*'): string => {
  const peer = request.socket.remoteAddress;
  const sent = addressHeader && isTrustedProxy(peer, trusted)
    ? String(request.headers[addressHeader.toLowerCase()] ?? '').split(',').pop()!.trim()
    : '';
  return (sent || peer || 'unknown').replace(/^::ffff:/, '');
};

export function authServer(env: Env, addressHeader = '', trustedProxies?: string): { server: Server; idle: () => Promise<void> } {
  const trusted = parseTrustedProxies(trustedProxies);
  const maxBodyBytes = serviceConfig(env).maxBodyBytes;
  const working = new Set<Promise<unknown>>();
  const ctx = {
    waitUntil(work: Promise<unknown>) {
      const done = work.catch((error: Error) => logger.error({ route: 'after', error: error.name })).finally(() => working.delete(done));
      working.add(done);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(name, String(value));
      // Overwrite any client-sent cf-connecting-ip with the real peer / proxy address.
      headers.set('cf-connecting-ip', addressOf(incoming, addressHeader, trusted));
      const method = incoming.method ?? 'GET';
      const contentLength = Number(incoming.headers['content-length'] ?? 0);
      const tooLarge = Number.isFinite(contentLength) && contentLength > maxBodyBytes;
      const hasBody = method !== 'GET' && method !== 'HEAD' && !tooLarge;
      const request = new Request(new URL(incoming.url?.startsWith('/') ? `http://auth${incoming.url}` : 'http://auth/'), {
        method, headers, ...(hasBody ? { body: Readable.toWeb(incoming) as unknown as ReadableStream, duplex: 'half' } : {}),
      } as RequestInit);
      const response = await worker.fetch(request, env, ctx);
      const outHeaders: Record<string, string | string[]> = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outHeaders['set-cookie'] = cookies;
      if (!incoming.complete) outHeaders.connection = 'close';
      outgoing.writeHead(response.status, outHeaders);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      if (!incoming.complete) outgoing.once('finish', () => incoming.destroy());
    })().catch((error: Error) => {
      logger.error({ route: 'http', error: error.name });
      if (!outgoing.headersSent) outgoing.writeHead(400);
      outgoing.end();
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  return { server, idle: async () => { while (working.size) await Promise.all(working); } };
}
