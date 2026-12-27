// Goaal share relay for running on your own machine or network (`goaal relay`).
// It speaks the same protocol as the hosted relay service in relay/: every call is a
// POST to /v2/share/<action> answered with { code, data, success }. It holds one
// encrypted copy of each shared goal. The key is in the share code (or, in older share
// links, after `#`) and never reaches this server, so it stores only ciphertext plus who is connected. Only the
// host (who holds the host token) can see members, remove someone, or stop sharing.
// Shares created with a verifier (Goaal 1.3 and later) also need the room proof on every
// call (Authorization: Goaal <proof>, see deriveRoomAuth), so the share ID alone is not
// enough and a wrong key cannot join; a wrong proof gets the same answer as a missing share.
// A member may send their display name with `read`, encrypted with the share key; it is
// stored as an opaque blob and listed only to the host.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { EncryptedPayload } from './share-crypto.ts';

export interface RelayMember {
  joinedAt: number;
  // The member's display name, encrypted by the member. This relay cannot read it.
  name?: EncryptedPayload;
}

// One share as stored in shares/<shareId>.json: ciphertext plus who joined.
export interface RelayShare {
  hostTokenHash: string;
  hostMemberId: string;
  version: number;
  payload: EncryptedPayload;
  members: Record<string, RelayMember>;
  // SHA-256 of the room proof, when the host sent one.
  verifier?: string;
  // Member IDs the host removed.
  removed?: string[];
  createdAt: number;
  updatedAt: number;
}

// A request body. IDs are checked with ID before use; the rest is checked by each action.
export interface RelayInput {
  shareId: string;
  memberId: string;
  payload?: unknown;
  knownVersion?: unknown;
  baseVersion?: unknown;
  verifier?: unknown;
  name?: unknown;
}

type RelayError = Error & { status?: number };

export const RELAY_MAX_BYTES = 30 * 1024 * 1024;
export const ONLINE_MS = 30 * 1000;
const MAX_MEMBERS = 100;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const token = (bytes: number): string => randomBytes(bytes).toString('base64url');
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const hash = (value: unknown): Buffer => createHash('sha256').update(String(value)).digest();
const PROOF = /^[A-Za-z0-9_-]{43}$/;
const REMOVED = 'you were removed from this share';

// Constant-time check of the room proof against the stored verifier.
function proofMatches(share: RelayShare, req: IncomingMessage): boolean {
  if (!share.verifier) return true;
  const proof = /^Goaal ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
  const given = createHash('sha256').update(Buffer.from(proof ?? '', 'base64url')).digest();
  const expected = Buffer.from(share.verifier, 'base64url');
  return Boolean(proof) && expected.length === given.length && timingSafeEqual(given, expected);
}

function validPayload(payload: unknown): payload is EncryptedPayload {
  return typeof payload === 'object' && payload !== null && 'iv' in payload && 'data' in payload && typeof payload.iv === 'string' && /^[A-Za-z0-9_-]{16}$/.test(payload.iv) &&
    typeof payload.data === 'string' && BASE64URL.test(payload.data);
}

// An encrypted name: same shape as a payload, at most MAX_NAME_CHARS of ciphertext.
export const MAX_NAME_CHARS = 480;
const validName = (name: unknown): name is EncryptedPayload => validPayload(name) && name.data.length <= MAX_NAME_CHARS;

export function createRelayHandler({ directory }: { directory: string }) {
  const folder = join(resolve(directory), 'shares');
  const queues = new Map<string, Promise<unknown>>();
  // Last-seen times live in memory, so polling does not rewrite the share file.
  const presence = new Map<string, Map<string, number>>();
  const file = (id: string): string => join(folder, `${id}.json`);

  // One change at a time per share, so versions never skip or repeat.
  function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const next = (queues.get(id) || Promise.resolve()).then(action, action);
    queues.set(id, next.catch(() => {}));
    return next;
  }

  async function load(id: string): Promise<RelayShare | null> {
    try {
      const share = JSON.parse(await readFile(file(id), 'utf8')) as RelayShare;
      // No prototype: a member ID such as propertyIsEnumerable must not look like someone who joined.
      share.members = Object.assign(Object.create(null) as RelayShare['members'], share.members);
      return share;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }

  async function store(id: string, share: RelayShare): Promise<void> {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = `${file(id)}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(share)); } finally { await handle.close(); }
      await rename(temporary, file(id));
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  const isHost = (share: RelayShare, req: IncomingMessage): boolean => {
    const value = req.headers['x-host-token'];
    return typeof value === 'string' && Boolean(value) && timingSafeEqual(hash(value), Buffer.from(share.hostTokenHash, 'base64'));
  };

  // Records a visit. Returns false when the share is full, and true the first time a
  // member joins, when the share file must be saved. The host is not a member.
  function seen(id: string, share: RelayShare, memberId: string): false | { joined: boolean } {
    if (!presence.has(id)) presence.set(id, new Map());
    presence.get(id)!.set(memberId, Date.now());
    if (memberId === share.hostMemberId || share.members[memberId]) return { joined: false };
    if (share.removed?.includes(memberId)) return false;
    if (Object.keys(share.members).length >= MAX_MEMBERS) return false;
    share.members[memberId] = { joinedAt: Date.now() };
    return { joined: true };
  }
  const lastSeen = (id: string, memberId: string, member: RelayMember): number => presence.get(id)?.get(memberId) || member.joinedAt;

  // The same envelope as the hosted relay service.
  function reply(res: ServerResponse, code: number, data: Record<string, unknown>): void {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(code === 200 ? { code, data, success: true } : { code, data: { message: 'unable to perform operation', errors: data.errors, ...data }, success: false }));
  }
  const fail = (res: ServerResponse, code: number, errors: string, extra: Record<string, unknown> = {}): void => reply(res, code, { errors, ...extra });

  async function body(req: IncomingMessage): Promise<RelayInput> {
    if (!req.headers['content-type']?.startsWith('application/json')) throw Object.assign(new Error('JSON required'), { status: 415 });
    let length = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      length += chunk.length;
      if (length > RELAY_MAX_BYTES) throw Object.assign(new Error('the shared goal is too large for this relay'), { status: 413 });
      chunks.push(chunk);
    }
    try { return (JSON.parse(Buffer.concat(chunks).toString()) || {}) as RelayInput; }
    catch { throw Object.assign(new Error('invalid request body'), { status: 400 }); }
  }

  const actions = {
    // The client picks the share ID because it is sealed into the encrypted payload.
    async create(input: RelayInput, res: ServerResponse) {
      if (!validPayload(input.payload) || !ID.test(input.memberId || '')) return fail(res, 400, 'invalid share');
      const shareId = input.shareId;
      if (await load(shareId)) return fail(res, 409, 'share already exists');
      const hostToken = token(32);
      const now = Date.now();
      await store(shareId, {
        hostTokenHash: hash(hostToken).toString('base64'), hostMemberId: input.memberId, version: 1,
        payload: input.payload, members: {}, createdAt: now, updatedAt: now,
        ...(typeof input.verifier === 'string' && PROOF.test(input.verifier) ? { verifier: input.verifier } : {}),
      });
      return reply(res, 200, { shareId, hostToken, version: 1 });
    },
    async read(input: RelayInput, res: ServerResponse, share: RelayShare) {
      if (!ID.test(input.memberId || '') || !Number.isSafeInteger(input.knownVersion)) return fail(res, 400, 'invalid read');
      // name: missing keeps the stored name, null removes it.
      if (input.name !== undefined && input.name !== null && !validName(input.name)) return fail(res, 400, 'invalid name');
      if (share.removed?.includes(input.memberId)) return fail(res, 403, REMOVED);
      const visit = seen(input.shareId, share, input.memberId);
      if (!visit) return fail(res, 403, 'this share is full');
      const member = share.members[input.memberId];
      let named = false;
      if (member && input.name !== undefined) {
        const name = input.name ? { iv: (input.name as EncryptedPayload).iv, data: (input.name as EncryptedPayload).data } : undefined;
        named = member.name?.iv !== name?.iv || member.name?.data !== name?.data;
        if (name) member.name = name; else delete member.name;
      }
      if (visit.joined || named) await store(input.shareId, share);
      return reply(res, 200, { version: share.version, payload: input.knownVersion === share.version ? null : share.payload });
    },
    async update(input: RelayInput, res: ServerResponse, share: RelayShare) {
      if (!validPayload(input.payload) || !Number.isSafeInteger(input.baseVersion)) return fail(res, 400, 'invalid update');
      if (share.removed?.includes(input.memberId)) return fail(res, 403, REMOVED);
      if (input.memberId !== share.hostMemberId && !share.members[input.memberId]) return fail(res, 403, 'join the share before saving to it');
      presence.get(input.shareId)?.set(input.memberId, Date.now());
      if (input.baseVersion !== share.version) return fail(res, 409, 'someone saved first', { version: share.version });
      Object.assign(share, { version: share.version + 1, payload: input.payload, updatedAt: Date.now() });
      await store(input.shareId, share);
      return reply(res, 200, { version: share.version });
    },
    async stop(input: RelayInput, res: ServerResponse, share: RelayShare, req: IncomingMessage) {
      if (!isHost(share, req)) return fail(res, 403, 'only the host can do this');
      await unlink(file(input.shareId));
      presence.delete(input.shareId);
      return reply(res, 200, { stopped: true });
    },
    async members(input: RelayInput, res: ServerResponse, share: RelayShare, req: IncomingMessage) {
      if (!isHost(share, req)) return fail(res, 403, 'only the host can do this');
      const now = Date.now();
      const others = Object.entries(share.members).map(([memberId, member]) => lastSeen(input.shareId, memberId, member));
      return reply(res, 200, {
        joined: others.length, online: others.filter(seenAt => now - seenAt < ONLINE_MS).length,
        list: Object.entries(share.members).map(([memberId, member]) => ({
          memberId, joinedAt: member.joinedAt, online: now - lastSeen(input.shareId, memberId, member) < ONLINE_MS, ...(member.name ? { name: member.name } : {}),
        })),
      });
    },
    // The removed member ID is refused from now on. Whoever holds the code can still join
    // under a new member ID; stop sharing and share again to change the key.
    async remove(input: RelayInput, res: ServerResponse, share: RelayShare, req: IncomingMessage) {
      if (!isHost(share, req)) return fail(res, 403, 'only the host can do this');
      if (!ID.test(input.memberId || '') || input.memberId === share.hostMemberId) return fail(res, 400, 'invalid member');
      const known = Boolean(share.members[input.memberId]);
      delete share.members[input.memberId];
      share.removed = [...new Set([...(share.removed ?? []), input.memberId])];
      presence.get(input.shareId)?.delete(input.memberId);
      await store(input.shareId, share);
      return reply(res, 200, { removed: known });
    },
    async leave(input: RelayInput, res: ServerResponse, share: RelayShare) {
      delete share.members[input.memberId];
      presence.get(input.shareId)?.delete(input.memberId);
      await store(input.shareId, share);
      return reply(res, 200, { left: true });
    },
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://relay');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'v2' && parts[1] === 's' && parts.length === 3 && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end('This is a Goaal share link.\n\nTo work on this goal, open Goaal, choose More > Join shared goal, and paste the whole link, including the part after #. Or run: goaal share join "<link>"\n');
    }
    if (parts[0] === 'v2' && parts[1] === 'status' && parts.length === 2 && req.method === 'GET') return reply(res, 200, { status: 'ok' });
    const action = parts[0] === 'v2' && parts[1] === 'share' && parts.length === 3 && Object.hasOwn(actions, parts[2]) ? actions[parts[2] as keyof typeof actions] : null;
    if (!action) return fail(res, 404, `route ${url.pathname} was not found`);
    if (req.method !== 'POST') return fail(res, 404, `route ${url.pathname} was not found`);
    const input = await body(req);
    if (!ID.test(input.shareId || '')) return fail(res, 400, 'invalid share ID');
    if (action === actions.create) return serial(input.shareId, () => actions.create(input, res));

    return serial(input.shareId, async () => {
      const share = await load(input.shareId);
      if (!share || !proofMatches(share, req)) return fail(res, 404, 'share not found');
      return action(input, res, share, req);
    });
  }

  return (req: IncomingMessage, res: ServerResponse) => handle(req, res).catch((error: RelayError) => {
    if (!error.status) console.error('Goaal relay failed:', error.message);
    if (!res.headersSent) fail(res, error.status || 500, error.status ? error.message : 'try again');
    else res.end();
  });
}

export async function startRelay({ port = 8787, host = '127.0.0.1', directory }: { port?: number; host?: string; directory: string }): Promise<Server> {
  const server = createServer(createRelayHandler({ directory }));
  server.listen(port, host);
  await new Promise((resolveListen, reject) => { server.once('listening', resolveListen); server.once('error', reject); });
  return server;
}
