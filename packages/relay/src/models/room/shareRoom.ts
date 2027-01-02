// One Durable Object per share (ROOMS.idFromName(shareId)). It keeps the share record in
// its own storage and holds the members' WebSockets with the Hibernation API, so an idle
// room is evicted from memory and costs nothing while its sockets stay open.
//
// Storage keys:
//   share          the ShareMeta record
//   member:<id>    { joinedAt, name?, tokenHash? } for each person who joined (the host is not a member).
//                  name is the member's display name, encrypted by them: an opaque blob that
//                  only the host's members list returns. tokenHash is the SHA-256 hash of their member token.
//   removed:<id>   { at } for members the host removed
//   follow:<id>    { code, until } while someone looks at the goal on a Goaal server, which then hears about changes
//   untold         true while the server can't be told anything, so that it asks by itself
//
// Every call first checks the room proof (see helpers/@crypto.ts). A wrong proof and a
// share that does not exist get the same NOT_FOUND answer.
import { DurableObject } from 'cloudflare:workers';
import type { EncryptedPayload, Env, MemberInfo, RoomResult } from '../../types/_interface.ts';
import { CLOSE } from '../../types/_enums.ts';
import { ID, SUBPROTOCOL } from '../../constants/index.ts';
import { serviceConfig } from '../../constants/config.ts';
import { hashToken, newToken, proofMatches, tokenMatches } from '../../helpers/@crypto.ts';
import Echo from '../../helpers/@response.ts';
import { tellServer, tellsServer } from '../../helpers/@server.ts';
import { deletePrefix, payloadPrefix } from '../goals/goalStore.ts';

// The same answer for a share that does not exist and for a wrong room proof, so a caller
// without the key cannot tell whether a room exists.
export const NOT_FOUND: RoomResult = { status: 404, errors: 'share not found' };

export interface ShareMeta {
  shareId: string;
  verifier: string;
  hostTokenHash: string;
  hostMemberId: string;
  version: number;
  // The R2 key of the current encrypted goal.
  ref: string;
  createdAt: number;
  updatedAt: number;
  lastActiveAt: number;
}

interface SocketInfo {
  memberId: string;
}

interface FollowRecord {
  code: string;
  until: number;
}

interface MemberRecord {
  joinedAt: number;
  name?: EncryptedPayload;
  tokenHash?: string;
}

// Activity is saved at most once a day, so reads rarely write.
const ACTIVE_WRITE_MS = 24 * 60 * 60 * 1000;

export class ShareRoom extends DurableObject<Env> {
  // HTTP visits, in memory only. Open sockets also count as online.
  private seen = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private get kv() { return this.ctx.storage.kv; }
  private meta(): ShareMeta | undefined { return this.kv.get<ShareMeta>('share'); }
  private limits() { return serviceConfig(this.env); }

  private async proven(proof: unknown): Promise<ShareMeta | null> {
    const meta = this.meta();
    return (await proofMatches(proof, meta?.verifier)) && meta ? meta : null;
  }

  private memberIds(meta: ShareMeta): string[] {
    return [...this.kv.list({ prefix: 'member:' })].map(([key]) => key.slice('member:'.length)).filter(id => id !== meta.hostMemberId);
  }

  private sockets(memberId?: string): WebSocket[] {
    return this.ctx.getWebSockets(memberId).filter(ws => ws.readyState === WebSocket.READY_STATE_OPEN);
  }

  private follower(memberId: string): FollowRecord | undefined {
    const record = this.kv.get<FollowRecord>(`follow:${memberId}`);
    return record && record.until > Date.now() ? record : undefined;
  }

  // The codes of everyone who looks at this goal now.
  private followers(except?: string): string[] {
    return [...this.kv.list<FollowRecord>({ prefix: 'follow:' })].filter(([key, { until }]) => key !== `follow:${except}` && until > Date.now()).map(([, { code }]) => code);
  }

  private follow(memberId: string, code: string | null | undefined): void {
    if (code) this.kv.put(`follow:${memberId}`, { code, until: Date.now() + this.limits().lookingMs } satisfies FollowRecord);
    else if (code === null && this.kv.delete(`follow:${memberId}`)) this.seen.delete(memberId);
  }

  // The server answers at once, and works on it later.
  private tellServer(said: { goals?: string[]; members?: string[] }): void {
    if (!tellsServer(this.env) || !(said.goals?.length || said.members?.length)) return;
    this.ctx.waitUntil(tellServer(this.env, said).then(arrived => {
      // Not in a share that was just deleted.
      if (!arrived && this.meta()) this.kv.put('untold', true);
      else if (arrived) this.kv.delete('untold');
    }));
  }

  private counts(meta: ShareMeta, closing?: WebSocket) {
    const now = Date.now();
    const connected = new Set(this.sockets().filter(ws => ws !== closing).map(ws => (ws.deserializeAttachment() as SocketInfo).memberId));
    const members = this.memberIds(meta);
    const online = (id: string): boolean => connected.has(id) || this.follower(id) !== undefined || now - (this.seen.get(id) ?? 0) < this.limits().onlineMs;
    const list = members.map((id): MemberInfo => {
      const record = this.kv.get<MemberRecord>(`member:${id}`)!;
      return { memberId: id, joinedAt: record.joinedAt, online: online(id), ...(record.name ? { name: record.name } : {}) };
    });
    return { joined: members.length, online: members.filter(online).length, list };
  }

  private send(message: unknown, except?: { memberId?: string; socket?: WebSocket }): void {
    const text = JSON.stringify(message);
    for (const ws of this.sockets()) {
      if (ws === except?.socket || (except?.memberId && (ws.deserializeAttachment() as SocketInfo).memberId === except.memberId)) continue;
      try { ws.send(text); } catch { /* The socket is closing; its close handler cleans up. */ }
    }
  }

  // Tells a socket why it is closing, then closes it. The message arrives at once, even
  // where the closing handshake is slow.
  private end(ws: WebSocket, code: number, reason: 'removed' | 'stopped' | 'left' | 'replaced'): void {
    try { ws.send(JSON.stringify({ type: 'ended', reason })); } catch { /* Already closing. */ }
    try { ws.close(code, reason); } catch { /* Already closed. */ }
  }

  private announceMembers(meta: ShareMeta, closing?: WebSocket): void {
    if (!this.meta()) return;
    const { joined, online } = this.counts(meta, closing);
    this.send({ type: 'members', joined, online }, { socket: closing });
    // Only the host sees how many there are.
    const host = this.follower(meta.hostMemberId);
    if (host) this.tellServer({ members: [host.code] });
  }

  private touch(now: number): void {
    const current = this.meta();
    if (!current || now - current.lastActiveAt < ACTIVE_WRITE_MS) return;
    this.kv.put('share', { ...current, lastActiveAt: now });
    void this.ctx.storage.setAlarm(now + this.limits().inactiveMs);
  }

  // A member who is new joins here, while the share has room. The host is not a member.
  private admit(meta: ShareMeta, memberId: string, now: number, tokenHash?: string): RoomResult | null {
    if (this.kv.get(`removed:${memberId}`)) return { status: 403, errors: 'you were removed from this share' };
    if (memberId === meta.hostMemberId || this.kv.get(`member:${memberId}`)) return null;
    if (this.memberIds(meta).length >= this.limits().maxMembers) return { status: 403, errors: 'this share is full' };
    this.kv.put(`member:${memberId}`, { joinedAt: now, ...(tokenHash ? { tokenHash } : {}) } satisfies MemberRecord);
    return null;
  }

  // Stores or removes a member's encrypted name. undefined: no change.
  private rename(meta: ShareMeta, memberId: string, name: EncryptedPayload | null | undefined): void {
    if (name === undefined || memberId === meta.hostMemberId) return;
    const record = this.kv.get<MemberRecord>(`member:${memberId}`);
    if (!record || (record.name?.iv === name?.iv && record.name?.data === name?.data)) return;
    this.kv.put(`member:${memberId}`, {
      joinedAt: record.joinedAt,
      ...(record.tokenHash ? { tokenHash: record.tokenHash } : {}),
      ...(name ? { name } : {}),
    } satisfies MemberRecord);
  }

  async has(): Promise<boolean> {
    return this.meta() !== undefined;
  }

  async create(input: { shareId: string; verifier: string; hostTokenHash: string; hostMemberId: string; ref: string }): Promise<RoomResult> {
    if (this.meta()) return { status: 409, errors: 'share already exists' };
    const now = Date.now();
    this.kv.put('share', { ...input, version: 1, createdAt: now, updatedAt: now, lastActiveAt: now } satisfies ShareMeta);
    await this.ctx.storage.setAlarm(now + this.limits().inactiveMs);
    return { status: 200, data: { shareId: input.shareId, version: 1 } };
  }

  // Returns the R2 key of the current version, or null when the caller has it already.
  async read(input: {
    proof: unknown;
    memberId: string;
    knownVersion: number;
    name?: EncryptedPayload | null;
    follow?: string | null;
    hostToken?: unknown;
    memberToken?: unknown;
  }): Promise<RoomResult & { ref?: string | null }> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    const isHost = input.memberId === meta.hostMemberId;
    let pendingToken: string | undefined;
    let pendingTokenHash: string | undefined;
    let verifiedExisting = false;
    if (isHost) {
      if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    } else {
      if (this.kv.get(`removed:${input.memberId}`)) return { status: 403, errors: 'you were removed from this share' };
      const existing = this.kv.get<MemberRecord>(`member:${input.memberId}`);
      if (existing) {
        if (existing.tokenHash && !(await tokenMatches(input.memberToken, existing.tokenHash))) {
          return { status: 403, errors: 'invalid member token' };
        }
        verifiedExisting = true;
      } else {
        pendingToken = newToken();
        pendingTokenHash = await hashToken(pendingToken);
      }
    }
    const now = Date.now();
    let admitted = false;
    let beforeJoined = 0;
    let beforeOnline = 0;
    let current: ShareMeta | undefined;
    const refused = this.ctx.storage.transactionSync(() => {
      current = this.meta();
      if (!current) return NOT_FOUND;
      const before = this.counts(current);
      beforeJoined = before.joined;
      beforeOnline = before.online;
      if (!isHost) {
        if (this.kv.get(`removed:${input.memberId}`)) return { status: 403, errors: 'you were removed from this share' };
        const existingNow = this.kv.get<MemberRecord>(`member:${input.memberId}`);
        if (verifiedExisting && !existingNow) return { status: 403, errors: 'invalid member token' };
        if (!verifiedExisting && existingNow) {
          if (existingNow.tokenHash) return { status: 403, errors: 'invalid member token' };
        } else if (!existingNow) {
          const answer = this.admit(current, input.memberId, now, pendingTokenHash);
          if (answer) return answer;
          admitted = true;
        }
      }
      this.rename(current, input.memberId, input.name);
      this.follow(input.memberId, input.follow);
      return null;
    });
    if (refused) return refused;
    if (!current) return NOT_FOUND;
    if (!isHost) {
      if (input.follow !== null) this.seen.set(input.memberId, now);
      const after = this.counts(current);
      if (after.online !== beforeOnline || after.joined !== beforeJoined) this.announceMembers(current);
    }
    this.touch(now);
    return {
      status: 200,
      data: {
        version: current.version,
        follows: Boolean(input.follow) && tellsServer(this.env) && !this.kv.get('untold'),
        ...(admitted && pendingToken ? { memberToken: pendingToken } : {}),
      },
      ref: input.knownVersion === current.version ? null : current.ref,
    };
  }

  // A quick check before the Worker uploads a new version, so strangers cannot fill R2.
  async canUpdate(input: { proof: unknown; memberId: string; baseVersion: number; hostToken?: unknown; memberToken?: unknown }): Promise<RoomResult> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    if (input.memberId === meta.hostMemberId) {
      if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    } else {
      if (this.kv.get(`removed:${input.memberId}`)) return { status: 403, errors: 'you were removed from this share' };
      const record = this.kv.get<MemberRecord>(`member:${input.memberId}`);
      if (!record) return { status: 403, errors: 'join the share before saving to it' };
      if (record.tokenHash && !(await tokenMatches(input.memberToken, record.tokenHash))) {
        return { status: 403, errors: 'invalid member token' };
      }
    }
    const current = this.meta();
    if (!current) return NOT_FOUND;
    if (input.baseVersion !== current.version) return { status: 409, errors: 'someone saved first', data: { version: current.version } };
    return { status: 200 };
  }

  // Makes an uploaded version current. Returns the key the Worker should delete: the old
  // version when saved, or the new upload when refused.
  async commit(input: { proof: unknown; memberId: string; baseVersion: number; ref: string; hostToken?: unknown; memberToken?: unknown }): Promise<RoomResult & { discard: string }> {
    const checked = await this.canUpdate(input);
    if (checked.status !== 200) return { ...checked, discard: input.ref };
    const now = Date.now();
    let hostMemberId = '';
    const result = this.ctx.storage.transactionSync(() => {
      const meta = this.meta();
      if (!meta) return { ...NOT_FOUND, discard: input.ref };
      if (input.memberId !== meta.hostMemberId) {
        if (this.kv.get(`removed:${input.memberId}`)) return { status: 403, errors: 'you were removed from this share', discard: input.ref };
        if (!this.kv.get(`member:${input.memberId}`)) return { status: 403, errors: 'join the share before saving to it', discard: input.ref };
      }
      if (meta.version !== input.baseVersion) return { status: 409, errors: 'someone saved first', data: { version: meta.version }, discard: input.ref };
      hostMemberId = meta.hostMemberId;
      this.kv.put('share', { ...meta, version: meta.version + 1, ref: input.ref, updatedAt: now, lastActiveAt: now });
      return { status: 200, data: { version: meta.version + 1 }, discard: meta.ref };
    });
    if (result.status === 200) {
      await this.ctx.storage.setAlarm(now + this.limits().inactiveMs);
      if (!this.meta()) {
        await this.ctx.storage.deleteAlarm();
      } else {
        if (input.memberId !== hostMemberId) this.seen.set(input.memberId, now);
        this.send({ type: 'version', version: result.data!.version }, { memberId: input.memberId });
        this.tellServer({ goals: this.followers(input.memberId) });
      }
    }
    return result;
  }

  async members(input: { proof: unknown; hostToken: unknown }): Promise<RoomResult> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    const current = this.meta();
    if (!current) return NOT_FOUND;
    return { status: 200, data: this.counts(current) };
  }

  async leave(input: { proof: unknown; memberId: string; hostToken?: unknown; memberToken?: unknown }): Promise<RoomResult> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    if (input.memberId === meta.hostMemberId) {
      if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    } else {
      const record = this.kv.get<MemberRecord>(`member:${input.memberId}`);
      if (record?.tokenHash && !(await tokenMatches(input.memberToken, record.tokenHash))) {
        return { status: 403, errors: 'invalid member token' };
      }
    }
    const current = this.meta();
    if (!current) return NOT_FOUND;
    for (const kind of ['member', 'follow']) this.kv.delete(`${kind}:${input.memberId}`);
    this.seen.delete(input.memberId);
    for (const ws of this.sockets(input.memberId)) this.end(ws, CLOSE.left, 'left');
    this.announceMembers(current);
    return { status: 200, data: { left: true } };
  }

  // The host removes one member: their sockets close at once and their member ID is refused
  // from now on. They still hold the key, so they could join again under a new member ID;
  // to shut someone out for good, stop sharing and share again (a new key).
  async remove(input: { proof: unknown; hostToken: unknown; memberId: string }): Promise<RoomResult> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    const current = this.meta();
    if (!current) return NOT_FOUND;
    if (!ID.test(input.memberId) || input.memberId === current.hostMemberId) return { status: 400, errors: 'invalid member' };
    const known = this.kv.get(`member:${input.memberId}`) !== undefined;
    // Their next question says why it ended.
    const looking = this.follower(input.memberId);
    if (looking) this.tellServer({ goals: [looking.code] });
    this.ctx.storage.transactionSync(() => {
      for (const kind of ['member', 'follow']) this.kv.delete(`${kind}:${input.memberId}`);
      this.kv.put(`removed:${input.memberId}`, { at: Date.now() });
    });
    this.seen.delete(input.memberId);
    for (const ws of this.sockets(input.memberId)) this.end(ws, CLOSE.removed, 'removed');
    this.announceMembers(current);
    return { status: 200, data: { removed: known } };
  }

  // Ends the share: closes every socket and deletes the record and every stored version.
  async stop(input: { proof: unknown; hostToken: unknown }): Promise<RoomResult> {
    const meta = await this.proven(input.proof);
    if (!meta) return NOT_FOUND;
    if (!(await tokenMatches(input.hostToken, meta.hostTokenHash))) return { status: 403, errors: 'only the host can do this' };
    const current = this.meta();
    if (!current) return NOT_FOUND;
    await this.wipe(current);
    return { status: 200, data: { stopped: true } };
  }

  private async wipe(meta: ShareMeta): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) this.end(ws, CLOSE.stopped, 'stopped');
    const codes = this.followers(meta.hostMemberId);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.seen.clear();
    // Only now, so that whoever asks finds that it ended.
    this.tellServer({ goals: codes });
    await deletePrefix(this.env.GOALS, payloadPrefix(meta.shareId));
  }

  // Shares nobody used for INACTIVE_DAYS are deleted.
  async alarm(): Promise<void> {
    const meta = this.meta();
    if (!meta) return;
    const due = meta.lastActiveAt + this.limits().inactiveMs;
    if (due > Date.now()) await this.ctx.storage.setAlarm(due);
    else await this.wipe(meta);
  }

  // WebSocket upgrade, forwarded by the Worker with the proof, member ID and token it read from
  // the Sec-WebSocket-Protocol header.
  async fetch(request: Request): Promise<Response> {
    const proof = request.headers.get('x-goaal-proof');
    const memberId = request.headers.get('x-goaal-member') ?? '';
    const hostToken = request.headers.get('x-goaal-host');
    const memberToken = request.headers.get('x-goaal-member-token');
    const meta = await this.proven(proof);
    if (!meta) return Echo.Result(NOT_FOUND);
    if (!ID.test(memberId)) return new Response(null, { status: 400 });
    if (memberId === meta.hostMemberId) {
      if (!(await tokenMatches(hostToken, meta.hostTokenHash))) return new Response(null, { status: 403 });
    } else {
      if (this.kv.get(`removed:${memberId}`)) return new Response(null, { status: 403 });
      const record = this.kv.get<MemberRecord>(`member:${memberId}`);
      if (!record) return new Response(null, { status: 403 });
      if (record.tokenHash && !(await tokenMatches(memberToken, record.tokenHash))) return new Response(null, { status: 403 });
    }
    const current = this.meta();
    if (!current) return Echo.Result(NOT_FOUND);
    if (memberId !== current.hostMemberId && (this.kv.get(`removed:${memberId}`) || !this.kv.get(`member:${memberId}`))) {
      return new Response(null, { status: 403 });
    }
    // One socket per member: a new one (a reconnect) replaces the old.
    for (const ws of this.sockets(memberId)) this.end(ws, CLOSE.replaced, 'replaced');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [memberId]);
    server.serializeAttachment({ memberId } satisfies SocketInfo);
    this.announceMembers(current);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': SUBPROTOCOL } });
  }

  // Clients only send "ping", which the auto-response answers. Anything else is refused.
  async webSocketMessage(ws: WebSocket): Promise<void> {
    ws.close(CLOSE.unexpected, 'unexpected message');
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed'); } catch { /* Already closed. */ }
    const meta = this.meta();
    if (meta) this.announceMembers(meta, ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const meta = this.meta();
    if (meta) this.announceMembers(meta, ws);
  }
}

