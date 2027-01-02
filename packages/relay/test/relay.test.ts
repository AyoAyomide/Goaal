import { createExecutionContext, SELF, env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { tellServer } from '../src/helpers/@server.ts';
import { call, connect, newShare, payload, randomId, randomIp, roomProof, settle, verifierOf } from './helpers.ts';

const objects = async (shareId: string): Promise<string[]> => (await env.GOALS.list({ prefix: `shares/${shareId}/` })).objects.map(object => object.key);

describe('status and plain routes', () => {
  it('advertises sockets', async () => {
    const response = await SELF.fetch('https://relay.test/v2/status', { headers: { 'cf-connecting-ip': randomIp() } });
    const body = await response.json<any>();
    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ status: 'ok', sockets: true });
  });

  it('serves the share link page and 404s unknown routes', async () => {
    const page = await SELF.fetch(`https://relay.test/v2/s/${randomId()}`);
    expect(await page.text()).toMatch(/Goaal share link/);
    expect((await SELF.fetch('https://relay.test/v2/share/sweep', { method: 'POST' })).status).toBe(404);
    expect((await SELF.fetch('https://relay.test/')).status).toBe(404);
  });
});

describe('share lifecycle', () => {
  it('create, read, update, members, leave, stop', async () => {
    const share = await newShare();
    const { shareId, proof, hostId, hostToken } = share;
    const ben = randomId();

    const first = await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof });
    expect(first.status).toBe(200);
    expect(first.body.data.version).toBe(1);
    expect(first.body.data.payload.data).toBeTruthy();
    const benToken = first.body.data.memberToken as string;
    expect(benToken).toBeTruthy();
    const again = await call('read', { shareId, memberId: ben, knownVersion: 1 }, { proof, memberToken: benToken });
    expect(again.body.data.payload).toBeNull();
    expect(again.body.data.memberToken).toBeUndefined();

    const members = await call('members', { shareId }, { proof, hostToken });
    expect(members.body.data).toMatchObject({ joined: 1, online: 1 });
    expect(members.body.data.list[0].memberId).toBe(ben);
    expect((await call('members', { shareId }, { proof })).status).toBe(403);

    const saved = await call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload('v2') }, { proof, memberToken: benToken });
    expect(saved.status).toBe(200);
    expect(saved.body.data.version).toBe(2);
    const stale = await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('v2b') }, { proof, hostToken });
    expect(stale.status).toBe(409);
    expect(stale.body.data.version).toBe(2);
    const stranger = await call('update', { shareId, memberId: randomId(), baseVersion: 2, payload: payload() }, { proof });
    expect(stranger.status).toBe(403);

    expect((await call('leave', { shareId, memberId: ben }, { proof, memberToken: benToken })).status).toBe(200);
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.joined).toBe(0);

    expect((await call('stop', { shareId }, { proof })).status).toBe(403);
    expect((await call('stop', { shareId }, { proof, hostToken })).status).toBe(200);
    expect((await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).status).toBe(404);
    expect(await objects(shareId)).toEqual([]);
  });

  it('keeps one R2 object per share: the new version is written, then the old one deleted', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const [v1] = await objects(shareId);
    expect(v1).toMatch(new RegExp(`^shares/${shareId}/1-`));
    await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('two') }, { proof, hostToken });
    await settle();
    const after = await objects(shareId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatch(new RegExp(`^shares/${shareId}/2-`));
    // A refused save leaves no object behind.
    await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('late') }, { proof, hostToken });
    await settle();
    expect(await objects(shareId)).toEqual(after);
    const read = await call('read', { shareId, memberId: hostId, knownVersion: 1 }, { proof, hostToken });
    expect(atob(read.body.data.payload.data.replace(/-/g, '+').replace(/_/g, '/'))).toBe('two');
  });

  it('refuses a second create for the same share without uploading to R2', async () => {
    const { shareId, proof } = await newShare();
    let putCalled = false;
    const goals = new Proxy(env.GOALS, {
      get(target, prop, receiver) {
        if (prop === 'put') return (...args: Parameters<R2Bucket['put']>) => { putCalled = true; return target.put(...args); };
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const again = await worker.fetch(new Request('https://relay.test/v2/share/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': randomIp() },
      body: JSON.stringify({ shareId, memberId: randomId(), payload: payload(), verifier: await verifierOf(proof) }),
    }) as Request<unknown, IncomingRequestCfProperties>, { ...env, GOALS: goals }, createExecutionContext());
    expect(again.status).toBe(409);
    expect(putCalled).toBe(false);
    expect(await objects(shareId)).toHaveLength(1);
  });
});

describe('proof of key', () => {
  it('refuses a wrong key the same way as a share that does not exist', async () => {
    const { shareId, proof } = await newShare();
    const wrong = await roomProof(randomId(32), shareId);
    const unknownId = randomId(24);
    const answers = await Promise.all([
      call('read', { shareId, memberId: randomId(), knownVersion: 0 }, { proof: wrong }),
      call('read', { shareId, memberId: randomId(), knownVersion: 0 }),
      call('read', { shareId: unknownId, memberId: randomId(), knownVersion: 0 }, { proof: await roomProof(randomId(32), unknownId) }),
      call('update', { shareId, memberId: randomId(), baseVersion: 1, payload: payload() }, { proof: wrong }),
      call('leave', { shareId, memberId: randomId() }, { proof: wrong }),
      call('members', { shareId }, { proof: wrong }),
      call('stop', { shareId }, { proof: wrong }),
    ]);
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(answers[2].body);
    }
    // The wrong key added nobody, and the share still works with the right key.
    expect((await call('read', { shareId, memberId: randomId(), knownVersion: 1 }, { proof })).status).toBe(200);
  });

  it('a wrong key adds no member and cannot open a socket', async () => {
    const { shareId, proof, hostToken } = await newShare();
    const wrong = await roomProof(randomId(32), shareId);
    await call('read', { shareId, memberId: randomId(), knownVersion: 0 }, { proof: wrong });
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.joined).toBe(0);
    const refused = await connect(shareId, wrong, randomId());
    expect(refused.socket).toBeUndefined();
    expect(refused.status).toBe(404);
    const unknown = await connect(randomId(24), wrong, randomId());
    expect(unknown.status).toBe(404);
  });

  it('refuses a create without a valid verifier', async () => {
    const answer = await call('create', { shareId: randomId(24), memberId: randomId(), payload: payload() });
    expect(answer.status).toBe(400);
  });
});

describe('rooms over WebSockets', () => {
  it('sends a new version to the other members of that room only', async () => {
    const a = await newShare();
    const other = await newShare();
    const ben = randomId();
    const cy = randomId();
    const benToken = (await call('read', { shareId: a.shareId, memberId: ben, knownVersion: 0 }, { proof: a.proof })).body.data.memberToken as string;
    const cyToken = (await call('read', { shareId: other.shareId, memberId: cy, knownVersion: 0 }, { proof: other.proof })).body.data.memberToken as string;
    const host = (await connect(a.shareId, a.proof, a.hostId, { hostToken: a.hostToken })).socket!;
    const benSocket = (await connect(a.shareId, a.proof, ben, { memberToken: benToken })).socket!;
    const cySocket = (await connect(other.shareId, other.proof, cy, { memberToken: cyToken })).socket!;
    await settle();
    const incoming = benSocket.next('version');
    const saved = await call('update', { shareId: a.shareId, memberId: a.hostId, baseVersion: 1, payload: payload('v2') }, { proof: a.proof, hostToken: a.hostToken });
    expect(saved.status).toBe(200);
    expect(await incoming).toEqual({ type: 'version', version: 2 });
    await settle();
    expect(cySocket.messages.filter(message => message.type === 'version')).toEqual([]);
    expect(host.messages.filter(message => message.type === 'version'), 'the saver is not told about its own save').toEqual([]);
    for (const socket of [host, benSocket, cySocket]) socket.ws.close(1000);
  });

  it('tells the room when someone comes online or goes away', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;
    const host = (await connect(shareId, proof, hostId, { hostToken })).socket!;
    await settle();
    const online = host.next('members');
    const benSocket = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    expect(await online).toEqual({ type: 'members', joined: 1, online: 1 });
    benSocket.ws.close(1000, 'bye');
    const later = await host.next('members');
    expect(later.joined).toBe(1);
    host.ws.close(1000);
  });

  it('keeps sockets across hibernation: an evicted room still delivers the next version', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;
    const benSocket = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    await settle();
    const { evictDurableObject } = await import('cloudflare:test');
    await evictDurableObject(env.ROOMS.get(env.ROOMS.idFromName(shareId)));
    const incoming = benSocket.next('version');
    expect((await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('v2') }, { proof, hostToken })).status).toBe(200);
    expect(await incoming).toEqual({ type: 'version', version: 2 });
    benSocket.ws.close(1000);
  });

  it('answers keep-alive pings', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const host = (await connect(shareId, proof, hostId, { hostToken })).socket!;
    const pong = new Promise(resolve => host.ws.addEventListener('message', event => { if (event.data === 'pong') resolve(true); }));
    host.ws.send('ping');
    expect(await pong).toBe(true);
    host.ws.close(1000);
  });

  it('only joined members can open a socket', async () => {
    const { shareId, proof } = await newShare();
    expect((await connect(shareId, proof, randomId())).status).toBe(403);
  });
});

describe('removing members and stopping', () => {
  it('the host removes a member: their socket closes and their ID is refused', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;
    const benSocket = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    expect((await call('remove', { shareId, memberId: ben }, { proof })).status).toBe(403);
    const removed = await call('remove', { shareId, memberId: ben }, { proof, hostToken });
    expect(removed.status).toBe(200);
    expect(removed.body.data.removed).toBe(true);
    expect(await benSocket.closed).toMatchObject({ code: 4003 });
    expect(benSocket.messages.at(-1)).toEqual({ type: 'ended', reason: 'removed' });
    const read = await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof, memberToken: benToken });
    expect(read.status).toBe(403);
    expect(read.body.data.errors).toMatch(/removed/);
    expect((await call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload() }, { proof, memberToken: benToken })).status).toBe(403);
    expect((await connect(shareId, proof, ben, { memberToken: benToken })).status).toBe(403);
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.joined).toBe(0);
    expect((await call('remove', { shareId, memberId: hostId }, { proof, hostToken })).status).toBe(400);
  });

  it('stop closes every socket and deletes all data', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;
    const benSocket = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    const host = (await connect(shareId, proof, hostId, { hostToken })).socket!;
    expect((await call('stop', { shareId }, { proof, hostToken })).status).toBe(200);
    expect(await benSocket.closed).toMatchObject({ code: 4004 });
    expect(await host.closed).toMatchObject({ code: 4004 });
    expect(await objects(shareId)).toEqual([]);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(shareId));
    const { runInDurableObject } = await import('cloudflare:test');
    const keys = await runInDurableObject(stub, async (_instance, state) => [...state.storage.kv.list()].length);
    expect(keys).toBe(0);
  });
});

describe('member names', () => {
  const stored = async (shareId: string, memberId: string) => {
    const { runInDurableObject } = await import('cloudflare:test');
    return runInDurableObject(env.ROOMS.get(env.ROOMS.idFromName(shareId)), async (_instance, state) => state.storage.kv.get<Record<string, unknown>>(`member:${memberId}`));
  };

  it('stores a name as an opaque blob and lists it to the host only', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const name = payload('ciphertext of a name');
    const first = await call('read', { shareId, memberId: ben, knownVersion: 0, name: { ...name, extra: 'dropped' } }, { proof });
    expect(first.status).toBe(200);
    const benToken = first.body.data.memberToken as string;
    // Members never get names back: not in their read, not in socket messages.
    expect(JSON.stringify(first.body)).not.toContain(name.data);
    expect(await stored(shareId, ben)).toEqual({ joinedAt: expect.any(Number), tokenHash: expect.any(String), name });

    const host = (await connect(shareId, proof, hostId, { hostToken })).socket!;
    const member = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    await settle();
    for (const message of [...host.messages, ...member.messages]) expect(JSON.stringify(message)).not.toContain(name.data);
    host.ws.close();
    member.ws.close();

    const listed = await call('members', { shareId }, { proof, hostToken });
    expect(listed.body.data.list).toEqual([{ memberId: ben, joinedAt: expect.any(Number), online: true, name }]);
    expect((await call('members', { shareId }, { proof })).status).toBe(403);

    // No name field keeps the name; a new one replaces it; null removes it (while preserving tokenHash).
    await call('read', { shareId, memberId: ben, knownVersion: 1 }, { proof, memberToken: benToken });
    expect((await stored(shareId, ben))!.name).toEqual(name);
    const renamed = payload('another name');
    await call('read', { shareId, memberId: ben, knownVersion: 1, name: renamed }, { proof, memberToken: benToken });
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.list[0].name).toEqual(renamed);
    await call('read', { shareId, memberId: ben, knownVersion: 1, name: null }, { proof, memberToken: benToken });
    expect(await stored(shareId, ben)).toEqual({ joinedAt: expect.any(Number), tokenHash: expect.any(String) });
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.list[0]).not.toHaveProperty('name');
  });

  it('refuses names that are too large or the wrong shape, and ignores the host\'s', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const big = { iv: randomId(12), data: 'A'.repeat(481) };
    for (const name of [big, 'Ben', { iv: 'short', data: 'AAAA' }, { iv: randomId(12), data: 'not base64!' }]) {
      const answer = await call('read', { shareId, memberId: ben, knownVersion: 0, name }, { proof });
      expect(answer.status).toBe(400);
      expect(answer.body.data.errors).toBe('invalid name');
    }
    // A refused read does not join.
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.joined).toBe(0);
    const fits = { iv: randomId(12), data: 'A'.repeat(480) };
    expect((await call('read', { shareId, memberId: ben, knownVersion: 0, name: fits }, { proof })).status).toBe(200);
    expect((await call('read', { shareId, memberId: hostId, knownVersion: 0, name: payload('host') }, { proof, hostToken })).status).toBe(200);
    expect(await stored(shareId, hostId)).toBeUndefined();
    expect((await call('members', { shareId }, { proof, hostToken })).body.data.list).toEqual([{ memberId: ben, joinedAt: expect.any(Number), online: true, name: fits }]);
  });
});

describe('limits', () => {
  it('caps members per share', async () => {
    const { shareId, proof } = await newShare();
    // MAX_MEMBERS is 3 in vitest.config.ts.
    for (let i = 0; i < 3; i++) expect((await call('read', { shareId, memberId: randomId(), knownVersion: 0 }, { proof })).status).toBe(200);
    const full = await call('read', { shareId, memberId: randomId(), knownVersion: 0 }, { proof });
    expect(full.status).toBe(403);
    expect(full.body.data.errors).toMatch(/full/);
  });

  it('refuses a share ID that is a path, and a body that is not JSON', async () => {
    const proof = await roomProof(randomId(32), 'x');
    const answer = await call('create', { shareId: '../../../../tmp/abcdef', memberId: randomId(), payload: payload(), verifier: await verifierOf(proof) });
    expect(answer.status).toBe(400);
    const broken = await SELF.fetch('https://relay.test/v2/share/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    expect(broken.status).toBe(400);
  });

  it('refuses bodies over the size limit', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    // MAX_BODY_MB is 1 in vitest.config.ts.
    const big = { iv: randomId(12), data: 'A'.repeat(1024 * 1024 + 10) };
    const answer = await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: big }, { proof, hostToken });
    expect(answer.status).toBe(413);
  });

  it('caps metadata routes at 16 KB', async () => {
    const { shareId, proof, hostToken } = await newShare();
    const pad = 'A'.repeat(17 * 1024);
    for (const action of ['read', 'members', 'remove', 'stop', 'leave']) {
      const answer = await call(action, { shareId, memberId: randomId(), knownVersion: 0, pad }, { proof, hostToken });
      expect(answer.status).toBe(413);
    }
  });

  it('checks auth and create limits before reading large or invalid request bodies', async () => {
    const huge = 'A'.repeat(1024 * 1024 + 100);
    // Missing Authorization header is rejected with 404 before body parsing (not 413/400/415).
    for (const action of ['update', 'read']) {
      const response = await SELF.fetch(`https://relay.test/v2/share/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': randomIp() },
        body: huge,
      });
      expect(response.status).toBe(404);
    }
    // Rate-limited create is rejected with 429 before body parsing (not 413/400).
    const ip = randomIp();
    for (let i = 0; i < 5; i++) {
      const shareId = randomId(24);
      const proof = await roomProof(randomId(32), shareId);
      expect((await call('create', { shareId, memberId: randomId(), payload: payload(), verifier: await verifierOf(proof) }, { ip })).status).toBe(200);
    }
    const over = await SELF.fetch('https://relay.test/v2/share/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: huge,
    });
    expect(over.status).toBe(429);
  });

  it('limits new shares per address per hour', async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const shareId = randomId(24);
      const proof = await roomProof(randomId(32), shareId);
      statuses.push((await call('create', { shareId, memberId: randomId(), payload: payload(), verifier: await verifierOf(proof) }, { ip })).status);
    }
    // CREATE_LIMIT_PER_HOUR is 5 in vitest.config.ts.
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('limits requests per address', async () => {
    const ip = randomIp();
    let limited = 0;
    // Limit is 120 per 60s window; allow up to 250 so a minute rollover mid-loop still triggers 429.
    for (let i = 0; i < 250 && limited === 0; i++) {
      const response = await SELF.fetch('https://relay.test/v2/status', { headers: { 'cf-connecting-ip': ip } });
      if (response.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });
});

describe('a relay for one server only', () => {
  it('answers that server, blocks leave from outside, and lets others only stop what they shared', async () => {
    const { shareId, proof, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;
    const ask = (action: string, props: object, body: unknown = { shareId, memberId: randomId(), knownVersion: 0 }, extra: Record<string, string> = {}) =>
      worker.fetch(new Request(`https://relay.test/v2/share/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${proof}`, 'x-host-token': hostToken, 'Goaal-Caller': 'someone', ...extra },
        body: JSON.stringify(body),
      }) as Request<unknown, IncomingRequestCfProperties>, { ...env, SERVER_ONLY: '1' }, Object.assign(Object.create(createExecutionContext()), { props }));
    expect((await ask('read', {})).status).toBe(403);
    expect((await ask('read', { server: true })).status).toBe(200);
    expect((await ask('leave', {}, { shareId, memberId: ben }, { 'x-member-token': benToken })).status).toBe(403);
    expect((await ask('leave', { server: true }, { shareId, memberId: ben }, { 'x-member-token': benToken })).status).toBe(200);
    expect((await ask('stop', {})).status).toBe(200);
  });
});

describe('logs', () => {
  it('hold only the route, status and duration: no addresses, share IDs or member IDs', async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => { lines.push(args.join(' ')); });
    const error = vi.spyOn(console, 'error').mockImplementation((...args) => { lines.push(args.join(' ')); });
    try {
      const ip = '10.123.45.67';
      const { shareId, proof, hostId, hostToken } = await newShare();
      const ben = randomId();
      const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof, ip })).body.data.memberToken as string;
      await call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload() }, { proof, memberToken: benToken, ip });
      await call('remove', { shareId, memberId: ben }, { proof, hostToken, ip });
      await connect(shareId, proof, hostId, { hostToken });
      await SELF.fetch(`https://relay.test/v2/s/${shareId}`, { headers: { 'cf-connecting-ip': ip } });
      expect(lines.length).toBeGreaterThan(3);
      for (const line of lines) {
        expect(Object.keys(JSON.parse(line)).sort()).toEqual(['ms', 'route', 'status']);
        for (const secret of [ip, shareId, ben, hostId, proof, hostToken, benToken]) expect(line).not.toContain(secret);
      }
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
});

describe('room proof', () => {
  it('matches the vector in Goaal (packages/server/tests/share-code.test.ts)', async () => {
    expect(await roomProof('A'.repeat(43), 'AbCdEfGhIjKlMnOpQrStUvWx')).toBe('3nZCjw418XVRdzFZiVVUHJj-yM8coqxON8PDD_q7TsQ');
  });
});

describe('news for the Goaal server', () => {
  const told = async (): Promise<{ goals?: string[]; members?: string[] }[]> => (await env.SERVER!.fetch('https://goaal-server/')).json();
  const code = (): string => `shard_0.${randomId(32)}`;
  const hears = async (what: string): Promise<{ goals: boolean; members: boolean }> => {
    await settle(100);
    const all = await told();
    return { goals: all.some(said => said.goals?.includes(what)), members: all.some(said => said.members?.includes(what)) };
  };

  it('says when others saved, to everyone who looks, and not to who saved', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const [host, ben, zoe] = [code(), code(), code()];
    const [benId, zoeId] = [randomId(), randomId()];
    const tokens = new Map<string, string>();
    const read = async (memberId: string, follow?: string | null) => {
      const auth = memberId === hostId ? { hostToken } : (tokens.has(memberId) ? { memberToken: tokens.get(memberId) } : {});
      const reply = await call('read', { shareId, memberId, knownVersion: 1, follow }, { proof, ...auth });
      if (reply.body.data?.memberToken) tokens.set(memberId, reply.body.data.memberToken);
      return reply;
    };
    expect((await read(hostId, host)).body.data.follows).toBe(true);
    expect((await read(benId, ben)).body.data.follows).toBe(true);
    // Zoe has the goal, but nobody looks at it there.
    expect((await read(zoeId)).body.data.follows).toBe(false);
    expect(await hears(host)).toEqual({ goals: false, members: true });

    await call('update', { shareId, memberId: benId, baseVersion: 1, payload: payload('v2') }, { proof, memberToken: tokens.get(benId) });
    expect((await hears(host)).goals).toBe(true);
    expect(await hears(ben)).toEqual({ goals: false, members: false });
    expect(await hears(zoe)).toEqual({ goals: false, members: false });

    // Online for as long as someone looks.
    const online = async () => (await call('members', { shareId }, { proof, hostToken })).body.data.list.find((member: any) => member.memberId === benId).online;
    expect(await online()).toBe(true);
    await read(benId, null);
    expect(await online()).toBe(false);
    await call('update', { shareId, memberId: hostId, baseVersion: 2, payload: payload('v3') }, { proof, hostToken });
    expect((await hears(ben)).goals).toBe(false);

    // Whoever is removed hears it, and so does everyone when it ends.
    await read(benId, ben);
    await read(zoeId, zoe);
    await call('remove', { shareId, memberId: benId }, { proof, hostToken });
    expect((await hears(ben)).goals).toBe(true);
    await call('stop', { shareId }, { proof, hostToken });
    expect((await hears(zoe)).goals).toBe(true);
  });

  it('does not promise news while the server can not be told', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const read = async (follow: string) => (await call('read', { shareId, memberId: hostId, knownVersion: 1, follow }, { proof, hostToken })).body.data.follows;
    const other = randomId();
    const otherToken = (await call('read', { shareId, memberId: other, knownVersion: 1 }, { proof })).body.data.memberToken as string;
    const change = async (baseVersion: number) => expect((await call('update', { shareId, memberId: other, baseVersion, payload: payload('new') }, { proof, memberToken: otherToken })).status).toBe(200);
    const lost = `shard_999.${randomId(32)}`;
    expect(await read(lost)).toBe(true);
    await change(1);
    await settle(100);
    expect(await read(lost)).toBe(false);
    // The next message that arrives makes it good again.
    const good = code();
    await read(good);
    await change(2);
    await settle(100);
    expect(await read(good)).toBe(true);
  });

  it('takes only codes of a server', async () => {
    const { shareId, proof } = await newShare();
    for (const follow of ['https://evil.test', 'shard_0.short', 5, {}]) expect((await call('read', { shareId, memberId: randomId(), knownVersion: 0, follow }, { proof })).status).toBe(400);
  });

  it('forwards SERVER_SECRET as X-Goaal-Relay-Secret when configured', async () => {
    const seen: Array<string | null> = [];
    const fakeServer = {
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('X-Goaal-Relay-Secret'));
        return new Response('{}');
      },
    } as unknown as Fetcher;
    expect(await tellServer({ ...env, SERVER: fakeServer, SERVER_SECRET: 'top-secret-token' }, { goals: [code()] })).toBe(true);
    expect(await tellServer({ ...env, SERVER: fakeServer, SERVER_SECRET: undefined }, { goals: [code()] })).toBe(true);
    expect(seen).toEqual(['top-secret-token', null]);
  });
});

describe('per-member and host authentication', () => {
  it('protects hostMemberId on read, update, leave and WebSocket with x-host-token', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const wrong = randomId(32);

    for (const badToken of [undefined, wrong]) {
      expect((await call('read', { shareId, memberId: hostId, knownVersion: 0 }, { proof, hostToken: badToken })).status).toBe(403);
      expect((await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('v2') }, { proof, hostToken: badToken })).status).toBe(403);
      expect((await call('leave', { shareId, memberId: hostId }, { proof, hostToken: badToken })).status).toBe(403);
      expect((await connect(shareId, proof, hostId, { hostToken: badToken })).status).toBe(403);
    }

    expect((await call('read', { shareId, memberId: hostId, knownVersion: 0 }, { proof, hostToken })).status).toBe(200);
    expect((await call('update', { shareId, memberId: hostId, baseVersion: 1, payload: payload('v2') }, { proof, hostToken })).status).toBe(200);
    const socket = (await connect(shareId, proof, hostId, { hostToken })).socket!;
    expect(socket).toBeDefined();
    expect((await call('leave', { shareId, memberId: hostId }, { proof, hostToken })).status).toBe(200);
    expect(await socket.closed).toMatchObject({ code: 4005 });
  });

  it('requires per-member token after join on read, update, leave and WebSocket', async () => {
    const { shareId, proof } = await newShare();
    const ben = randomId();
    const zoe = randomId();

    const joinedBen = await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof });
    expect(joinedBen.status).toBe(200);
    const benToken = joinedBen.body.data.memberToken as string;
    expect(benToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const joinedZoe = await call('read', { shareId, memberId: zoe, knownVersion: 0 }, { proof });
    const zoeToken = joinedZoe.body.data.memberToken as string;

    // Missing, random, or another member's token is rejected with 403.
    for (const badToken of [undefined, randomId(32), zoeToken]) {
      expect((await call('read', { shareId, memberId: ben, knownVersion: 1 }, { proof, memberToken: badToken })).status).toBe(403);
      expect((await call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload('v2') }, { proof, memberToken: badToken })).status).toBe(403);
      expect((await call('leave', { shareId, memberId: ben }, { proof, memberToken: badToken })).status).toBe(403);
      expect((await connect(shareId, proof, ben, { memberToken: badToken })).status).toBe(403);
    }

    // Valid member token succeeds across all endpoints.
    const repeat = await call('read', { shareId, memberId: ben, knownVersion: 1 }, { proof, memberToken: benToken });
    expect(repeat.status).toBe(200);
    expect(repeat.body.data.memberToken).toBeUndefined();
    expect((await call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload('v2') }, { proof, memberToken: benToken })).status).toBe(200);
    const socket = (await connect(shareId, proof, ben, { memberToken: benToken })).socket!;
    expect(socket).toBeDefined();
    expect((await call('leave', { shareId, memberId: ben }, { proof, memberToken: benToken })).status).toBe(200);
    expect(await socket.closed).toMatchObject({ code: 4005 });
  });

  it('allows legacy member records without tokenHash for backwards compatibility', async () => {
    const { shareId, proof } = await newShare();
    const legacy = randomId();
    const { runInDurableObject } = await import('cloudflare:test');
    await runInDurableObject(env.ROOMS.get(env.ROOMS.idFromName(shareId)), async (_instance, state) => {
      state.storage.kv.put(`member:${legacy}`, { joinedAt: Date.now() });
    });

    expect((await call('read', { shareId, memberId: legacy, knownVersion: 1 }, { proof })).status).toBe(200);
    expect((await call('update', { shareId, memberId: legacy, baseVersion: 1, payload: payload('v2') }, { proof })).status).toBe(200);
    const socket = (await connect(shareId, proof, legacy)).socket!;
    expect(socket).toBeDefined();
    expect((await call('leave', { shareId, memberId: legacy }, { proof })).status).toBe(200);
    expect(await socket.closed).toMatchObject({ code: 4005 });
  });
});

describe('concurrency and self-hosted address handling', () => {
  it('handles concurrent stop() safely during read() and update()', async () => {
    const { shareId, proof, hostId, hostToken } = await newShare();
    const ben = randomId();
    const benToken = (await call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof })).body.data.memberToken as string;

    const results = await Promise.all([
      call('read', { shareId, memberId: ben, knownVersion: 0 }, { proof, memberToken: benToken }),
      call('update', { shareId, memberId: ben, baseVersion: 1, payload: payload('race') }, { proof, memberToken: benToken }),
      call('stop', { shareId }, { proof, hostToken }),
      call('read', { shareId, memberId: hostId, knownVersion: 0 }, { proof, hostToken }),
    ]);
    for (const reply of results) expect([200, 404, 409, 503]).toContain(reply.status);
    await settle();
    expect(await objects(shareId)).toEqual([]);
  });

  it('ignores spoofed cf-connecting-ip when self-hosted without ADDRESS_HEADER, and honors ADDRESS_HEADER when set', async () => {
    const selfHostedEnv = { ...env, REQUEST_LIMITER: undefined, ADDRESS_HEADER: undefined };
    const createWith = async (targetEnv: typeof env, headers: Record<string, string>) => {
      const shareId = randomId(24);
      const proof = await roomProof(randomId(32), shareId);
      const response = await worker.fetch(new Request('https://relay.test/v2/share/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ shareId, memberId: randomId(), payload: payload(), verifier: await verifierOf(proof) }),
      }) as Request<unknown, IncomingRequestCfProperties>, targetEnv, createExecutionContext());
      return response.status;
    };

    // Varying cf-connecting-ip without REQUEST_LIMITER or ADDRESS_HEADER still shares the 'unknown' bucket and hits 429.
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push(await createWith(selfHostedEnv, { 'cf-connecting-ip': randomIp() }));
    expect(statuses[0]).toBe(200);
    expect(statuses[statuses.length - 1]).toBe(429);
    expect(statuses.filter(status => status === 429).length).toBeGreaterThanOrEqual(1);

    // With ADDRESS_HEADER configured, distinct values in that header get distinct buckets.
    const proxiedEnv = { ...env, REQUEST_LIMITER: undefined, ADDRESS_HEADER: 'x-real-ip' };
    const proxiedStatuses: number[] = [];
    for (let i = 0; i < 6; i++) proxiedStatuses.push(await createWith(proxiedEnv, { 'x-real-ip': randomIp(), 'cf-connecting-ip': '1.1.1.1' }));
    expect(proxiedStatuses).toEqual([200, 200, 200, 200, 200, 200]);
  });
});
