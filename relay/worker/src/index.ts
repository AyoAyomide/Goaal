// Goaal share relay on Cloudflare Workers. It speaks the same /v2 protocol as the Cloud
// Run relay (relay/src) and `goaal relay`, so the Goaal app barely changes:
//
//   GET  /v2/status                    { status: "ok", sockets: true }
//   GET  /v2/s/:shareId                a plain page for people who open an old share link
//   POST /v2/share/create              { shareId, memberId, payload, verifier } -> { shareId, hostToken, version }
//   POST /v2/share/read                { shareId, memberId, knownVersion, name? } -> { version, payload | null }
//                                        name: the member's encrypted display name ({ iv, data });
//                                        missing keeps the stored one, null removes it
//   POST /v2/share/update              { shareId, memberId, baseVersion, payload } -> { version } (409: someone saved first)
//   POST /v2/share/members   (host)    { shareId } -> { joined, online, list: [{ memberId, joinedAt, online, name? }] }
//   POST /v2/share/remove    (host)    { shareId, memberId } -> { removed }
//   POST /v2/share/stop      (host)    { shareId } -> { stopped }
//   POST /v2/share/leave               { shareId, memberId } -> { left }
//   GET  /v2/share/socket/:shareId     WebSocket, server to client only:
//                                        { type: "version", version }      someone saved; read it over HTTP
//                                        { type: "members", joined, online }
//                                        { type: "ended", reason }         removed | stopped | left | replaced, then close
//                                      The client may send "ping"; the room answers "pong".
//
// Every share call except create needs the room proof in `Authorization: Goaal <proof>`
// (for the socket: the Sec-WebSocket-Protocol entry `goaal-auth.<proof>`). Host calls
// also need `x-host-token`. Each share is one ShareRoom Durable Object; encrypted goals
// are R2 objects. Logs hold only the route, status and duration: no addresses, headers,
// share IDs or member IDs.
import type { Env, RoomResult } from './shared.ts';
import { ID, PROOF, fromResult, hashToken, json, limits, newToken, reply, sha256, validName, validPayload } from './shared.ts';
import { SUBPROTOCOL, payloadPrefix } from './room.ts';

export { ShareRoom } from './room.ts';
export { CreateLimiter } from './limiter.ts';

type Body = Record<string, unknown>;
class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const SHARE_PAGE = 'This is a Goaal share link.\n\n' +
  'To work on this goal, open Goaal, choose More > Join shared goal, and paste the whole link, ' +
  'including the part after #. Or run: goaal share join "<link>"\n\n' +
  'Install Goaal: npm install --global goaal\n';

// Reads a JSON body, refusing it as soon as it passes the size limit.
async function readBody(request: Request, maxBytes: number): Promise<Body> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, 'JSON required');
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw new HttpError(413, 'the shared goal is too large for this relay');
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) { await reader.cancel(); throw new HttpError(413, 'the shared goal is too large for this relay'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Body;
  } catch { /* Answered below. */ }
  throw new HttpError(400, 'invalid request body');
}

const proofOf = (request: Request): string | null => /^Goaal ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
const id = (value: unknown): string => (typeof value === 'string' && ID.test(value) ? value : '');
const isVersion = (value: unknown, min: number): value is number => Number.isSafeInteger(value) && (value as number) >= min;
const room = (env: Env, shareId: string) => env.ROOMS.get(env.ROOMS.idFromName(shareId));
const address = (request: Request): string => request.headers.get('cf-connecting-ip') ?? 'unknown';

async function create(request: Request, env: Env, body: Body): Promise<Response> {
  const shareId = id(body.shareId);
  const memberId = id(body.memberId);
  if (!shareId || !memberId || !validPayload(body.payload) || typeof body.verifier !== 'string' || !PROOF.test(body.verifier)) return reply(400, {}, 'invalid share');
  const limiter = env.CREATE_LIMITS.get(env.CREATE_LIMITS.idFromName(await hashText(`goaal-create:${address(request)}`)));
  if (!(await limiter.take(limits(env).createsPerHour))) return reply(429, {}, 'too many new shares, try again later');
  const ref = `${payloadPrefix(shareId)}1-${crypto.randomUUID()}.json`;
  await env.GOALS.put(ref, JSON.stringify({ iv: body.payload.iv, data: body.payload.data }), { httpMetadata: { contentType: 'application/json' } });
  const hostToken = newToken();
  const result = await room(env, shareId).create({ shareId, verifier: body.verifier, hostTokenHash: await hashToken(hostToken), hostMemberId: memberId, ref });
  if (result.status !== 200) {
    await env.GOALS.delete(ref);
    return fromResult(result);
  }
  // The host token is returned once and stored only as a hash.
  return reply(200, { shareId, hostToken, version: 1 });
}

async function read(request: Request, env: Env, body: Body): Promise<Response> {
  const shareId = id(body.shareId);
  const memberId = id(body.memberId);
  if (!shareId || !memberId || !isVersion(body.knownVersion, 0)) return reply(400, {}, 'invalid read');
  if (body.name !== undefined && body.name !== null && !validName(body.name)) return reply(400, {}, 'invalid name');
  // Only the two fields are kept, so nothing else is stored.
  const name = body.name ? { iv: body.name.iv, data: body.name.data } : body.name === null ? null : undefined;
  // An update can delete the object between the room's answer and the R2 read; ask again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await room(env, shareId).read({ proof: proofOf(request), memberId, knownVersion: body.knownVersion, name });
    if (result.status !== 200) return fromResult(result);
    const version = Number(result.data!.version);
    if (!result.ref) return reply(200, { version, payload: null });
    const object = await env.GOALS.get(result.ref);
    // The payload is passed through as stored, without parsing it again.
    if (object) return json(200, `{"code":200,"data":{"version":${version},"payload":${await object.text()}},"success":true}`);
  }
  return reply(503, {}, 'try again');
}

async function update(request: Request, env: Env, body: Body, ctx: ExecutionContext): Promise<Response> {
  const shareId = id(body.shareId);
  const memberId = id(body.memberId);
  if (!shareId || !memberId || !validPayload(body.payload) || !isVersion(body.baseVersion, 1)) return reply(400, {}, 'invalid update');
  const input = { proof: proofOf(request), memberId, baseVersion: body.baseVersion };
  const checked = await room(env, shareId).canUpdate(input);
  if (checked.status !== 200) return fromResult(checked);
  // Write the new version first, then make it current in the room, then delete the old one.
  const ref = `${payloadPrefix(shareId)}${body.baseVersion + 1}-${crypto.randomUUID()}.json`;
  await env.GOALS.put(ref, JSON.stringify({ iv: body.payload.iv, data: body.payload.data }), { httpMetadata: { contentType: 'application/json' } });
  const result = await room(env, shareId).commit({ ...input, ref });
  ctx.waitUntil(env.GOALS.delete(result.discard));
  return fromResult(result);
}

async function hostCall(request: Request, env: Env, body: Body, action: 'members' | 'stop' | 'remove'): Promise<Response> {
  const shareId = id(body.shareId);
  if (!shareId) return reply(400, {}, 'invalid share ID');
  const input = { proof: proofOf(request), hostToken: request.headers.get('x-host-token') };
  const stub = room(env, shareId);
  let result: RoomResult;
  if (action === 'remove') {
    const memberId = id(body.memberId);
    if (!memberId) return reply(400, {}, 'invalid member');
    result = await stub.remove({ ...input, memberId });
  } else result = action === 'stop' ? await stub.stop(input) : await stub.members(input);
  return fromResult(result);
}

async function leave(request: Request, env: Env, body: Body): Promise<Response> {
  const shareId = id(body.shareId);
  const memberId = id(body.memberId);
  if (!shareId || !memberId) return reply(400, {}, 'invalid leave');
  return fromResult(await room(env, shareId).leave({ proof: proofOf(request), memberId }));
}

// The proof and member ID travel in Sec-WebSocket-Protocol, not the URL, so they stay out
// of request logs: [ "goaal-v1", "goaal-auth.<proof>", "goaal-member.<memberId>" ].
async function socket(request: Request, env: Env, shareId: string): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return reply(426, {}, 'WebSocket upgrade required');
  const protocols = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map(item => item.trim());
  const proof = protocols.find(item => item.startsWith('goaal-auth.'))?.slice('goaal-auth.'.length) ?? '';
  const memberId = protocols.find(item => item.startsWith('goaal-member.'))?.slice('goaal-member.'.length) ?? '';
  if (!protocols.includes(SUBPROTOCOL) || !ID.test(shareId)) return reply(400, {}, 'invalid socket request');
  const headers = new Headers({ upgrade: 'websocket', 'x-goaal-proof': proof, 'x-goaal-member': memberId });
  return room(env, shareId).fetch(new Request('https://room/socket', { headers }));
}

async function hashText(text: string): Promise<string> {
  return [...new Uint8Array(await sha256(text))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const SHARE_ACTIONS = new Set(['create', 'read', 'update', 'members', 'remove', 'stop', 'leave']);

async function route(request: Request, env: Env, ctx: ExecutionContext, parts: string[]): Promise<Response> {
  if (env.REQUEST_LIMITER && !(await env.REQUEST_LIMITER.limit({ key: address(request) })).success) return reply(429, {}, 'rate limit exceeded');
  if (parts[1] === 'status' && parts.length === 2 && request.method === 'GET') {
    return reply(200, { message: 'service is up and running', status: 'ok', sockets: true, timestamp: new Date().toISOString() });
  }
  if (parts[1] === 's' && parts.length === 3 && request.method === 'GET') {
    return new Response(SHARE_PAGE, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (parts[1] === 'share' && parts[2] === 'socket' && parts.length === 4 && request.method === 'GET') return socket(request, env, parts[3]);
  if (parts[1] !== 'share' || parts.length !== 3 || !SHARE_ACTIONS.has(parts[2]) || request.method !== 'POST') return reply(404, {}, 'route was not found');
  const body = await readBody(request, limits(env).maxBodyBytes);
  switch (parts[2]) {
    case 'create': return create(request, env, body);
    case 'read': return read(request, env, body);
    case 'update': return update(request, env, body, ctx);
    case 'leave': return leave(request, env, body);
    default: return hostCall(request, env, body, parts[2] as 'members' | 'stop' | 'remove');
  }
}

// The route name for logs: never the share ID from the path.
function routeName(parts: string[]): string {
  if (parts[0] !== 'v2') return 'other';
  if (parts[1] === 's') return 's';
  if (parts[1] === 'share' && parts[2] === 'socket') return 'share/socket';
  if (parts[1] === 'share' && SHARE_ACTIONS.has(parts[2])) return `share/${parts[2]}`;
  return parts[1] === 'status' ? 'status' : 'other';
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const started = Date.now();
    const parts = new URL(request.url).pathname.split('/').filter(Boolean);
    let response: Response;
    try {
      response = parts[0] === 'v2' ? await route(request, env, ctx, parts) : reply(404, {}, 'route was not found');
    } catch (error) {
      if (error instanceof HttpError) response = reply(error.status, {}, error.message);
      else {
        console.error(JSON.stringify({ route: routeName(parts), error: (error as Error)?.name ?? 'Error' }));
        response = reply(500, {}, 'try again');
      }
    }
    console.log(JSON.stringify({ route: routeName(parts), status: response.status, ms: Date.now() - started }));
    return response;
  },
} satisfies ExportedHandler<Env>;
