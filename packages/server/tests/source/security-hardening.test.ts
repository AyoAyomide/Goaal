// Security hardening regression tests covering H1, H3, H4, H5, M6, M7, M8, M9, M10, and L1-L3.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../src/app.ts';
import { identityOf } from '../../src/access/token.ts';
import { readSettings } from '../../src/config.ts';
import { hashToken } from '../../src/helpers/@accessToken.ts';
import { privateLogger } from '../../src/helpers/@logger.ts';
import type { ChatRepository } from '../../src/models/chat-repository.ts';
import { checkpointInput } from '../../src/models/chat-schema.ts';
import { emptyTeam } from '../../src/models/chat-team.ts';
import { emptyShared, mergeWire, type WireChats } from '../../src/models/chat-shared.ts';
import { createGateway } from '../../src/models/gateway.ts';
import { validWorkspace } from '../../src/models/goal-rules.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createShares, type ShareState, type ShareStore } from '../../src/models/shares.ts';
import { appConnection } from '../../src/models/sqlite/app-tables.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { createShareTables, findShareCodes } from '../../src/models/sqlite/share-tables.ts';
import { createShardTables } from '../../src/models/sqlite/shard-tables.ts';
import type { FileContents } from '../../src/models/workspace-files.ts';
import { toRequest } from '../../src/node/api.ts';
import { APP_ADDRESS_REQUESTS_A_MINUTE, createUsers, REQUESTS_A_MINUTE } from '../../src/node/databases.ts';
import { startShareWatcher } from '../../src/node/share-watcher.ts';
import { createRouter, bindings } from '../../src/routes/router.ts';
import { addFileRoutes } from '../../src/routes/fileRoutes.ts';
import { addShareRoutes } from '../../src/routes/shareRoutes.ts';
import { clonePlaybookFiles, createAttachment } from '../../src/shared/attachments.ts';
import { relayUrl } from '../../src/shared/share-code.ts';
import { editNotes } from '../../src/shared/task-notes.ts';
import type { GoalEnv, ShareEnv } from '../../src/types/_interface.ts';
import { callAttachmentTool } from '../../src/tools/attachment-tools.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import type { GoalNode, Workspace } from '../../src/shared/types.ts';

const pair = await generateKeyPair('ES256', { extractable: true });
const pubJwk = { ...await exportJWK(pair.publicKey), alg: 'ES256', kid: 'sec' };
const SIGN_IN = {
  GOAAL_AUTH: 'openid',
  GOAAL_AUTH_ISSUER: 'https://sign-in.test',
  GOAAL_AUTH_AUDIENCE: 'goaal-test',
  GOAAL_AUTH_KEYS: JSON.stringify({ keys: [pubJwk] }),
  GOAAL_ALLOWED_ORIGINS: 'https://goaal.test',
  GOAAL_MCP_URL: 'https://mcp.goaal.test',
  GOAAL_RELAY_URL: 'https://relay.example.com',
};

function tempDir(t: TestContext, prefix = 'goaal-sec-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function makeMemoryRepo(initial: Workspace = { tabs: [] }) {
  let workspace: Workspace = structuredClone(initial);
  let revision = workspace.tabs.length ? 1 : 0;
  const repo = {
    async read() { return { revision, workspace: structuredClone(workspace) }; },
    async readSince() { return null; },
    async update<T>(mutator: (ws: Workspace) => T | Promise<T>): Promise<T> {
      const next = structuredClone(workspace);
      const out = await mutator(next);
      workspace = next;
      revision++;
      return out;
    },
    async compareAndSwap() { throw new Error('unused'); },
    async goalHistory() { return null; },
    async restoreGoal() { return null; },
    attachments: {
      save: async () => 'a'.repeat(64),
      read: async () => new Uint8Array(),
      inline: async <T>(a: T) => a,
      inlineWorkspace: async (ws: Workspace) => structuredClone(ws),
    },
  };
  return repo;
}

function makeEmptyChats(workspace: ReturnType<typeof makeMemoryRepo>): ChatRepository {
  return {
    workspace,
    now: () => Date.now(),
    mayHoldOthersTasks: async () => false,
    readGoal: async () => [],
    readGoalTeam: async goalId => emptyTeam(goalId),
    readGoalShared: async goalId => emptyShared(goalId),
    readPage: async () => null,
    readSaves: async () => 0,
    goalIds: async () => [],
    readAll: async () => [],
    find: async () => { throw new Error('unused'); },
    readThread: async () => { throw new Error('unused'); },
    search: async () => [],
    change: async (goalId, action) => action([], () => [], emptyTeam(goalId), emptyShared(goalId)),
  };
}

function makeShareStore(): ShareStore & { state: ShareState } {
  const state: ShareState = { relay: null, shares: [], notices: [], past: [] };
  return {
    state,
    read: async () => structuredClone(state),
    async change(action) {
      const draft = structuredClone(state);
      const result = await action(draft);
      Object.assign(state, draft);
      return result;
    },
  };
}

test('H1: relay client sends x-host-token / x-member-token, stores memberToken, and watcher passes WS token subprotocols', async t => {
  const seenHeaders: { action: string; hostToken: string | null; memberToken: string | null }[] = [];
  let savedPayload: unknown = null;
  let version = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.endsWith('/v2/status')) return Response.json({ code: 200, data: { sockets: true }, success: true });
    const action = url.split('/v2/share/')[1]!;
    seenHeaders.push({ action, hostToken: headers.get('x-host-token'), memberToken: headers.get('x-member-token') });
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (action === 'create') {
      savedPayload = body.payload;
      version = 1;
      return Response.json({ code: 200, data: { hostToken: 'host_sec_1', version }, success: true });
    }
    if (action === 'read') {
      const isHost = headers.get('x-host-token') === 'host_sec_1';
      return Response.json({
        code: 200,
        data: {
          version,
          payload: body.knownVersion === version ? null : savedPayload,
          ...(isHost ? {} : { memberToken: 'mem_sec_1' }),
        },
        success: true,
      });
    }
    if (action === 'update') {
      savedPayload = body.payload;
      version++;
      return Response.json({ code: 200, data: { version }, success: true });
    }
    if (action === 'leave' || action === 'stop') {
      return Response.json({ code: 200, data: { ok: true }, success: true });
    }
    return Response.json({ code: 404, data: {}, success: false }, { status: 404 });
  };

  const hostRepo = makeMemoryRepo({ tabs: [{ id: 'tab_h', tree: { id: 'node_h', title: 'Host Goal', completed: false, collapsed: false, deadline: null, children: [] } }] });
  const hostStore = makeShareStore();
  const emptyChats = makeEmptyChats(hostRepo);
  const hostShares = createShares({ repository: hostRepo, chats: emptyChats, store: hostStore, fetch: mockFetch });

  const shared = await hostShares.share('tab_h', 'https://relay.example.com');
  // Host modifies goal and syncs -> read and update must send x-host-token.
  await hostRepo.update(ws => { ws.tabs[0]!.tree.title = 'Host Updated'; });
  await hostShares.sync();

  const memberRepo = makeMemoryRepo();
  const memberStore = makeShareStore();
  const memberChats = makeEmptyChats(memberRepo);
  const memberShares = createShares({ repository: memberRepo, chats: memberChats, store: memberStore, fetch: mockFetch });

  const joined = await memberShares.join(shared.code);
  assert.equal(memberStore.state.shares[0]!.memberToken, 'mem_sec_1');

  // Exports must never include hostToken or memberToken.
  const exported = JSON.stringify(await callGoalTool(memberRepo, 'export_workspace'));
  assert.ok(!exported.includes('mem_sec_1'));
  assert.ok(!exported.includes('host_sec_1'));

  // Member modifies goal, syncs, then leaves -> must send x-member-token on read, update, leave.
  await memberRepo.update(ws => { ws.tabs[0]!.tree.title = 'Member Updated'; });
  await memberShares.sync();

  // Check connections() and WebSocket subprotocols in startShareWatcher.
  const [hostConn] = await hostShares.connections();
  const [memberConn] = await memberShares.connections();
  assert.equal(hostConn!.hostToken, 'host_sec_1');
  assert.equal(hostConn!.memberToken, undefined);
  assert.equal(memberConn!.memberToken, 'mem_sec_1');
  assert.equal(memberConn!.hostToken, undefined);

  const capturedProtocols: string[][] = [];
  class FakeSocket {
    constructor(_url: string, protocols?: string | string[]) {
      capturedProtocols.push(Array.isArray(protocols) ? protocols : protocols ? [protocols] : []);
    }
    addEventListener() {}
    close() {}
  }
  const hostWatcher = startShareWatcher(hostShares, { WebSocket: FakeSocket as unknown as typeof WebSocket, pollMs: 60_000 });
  const memberWatcher = startShareWatcher(memberShares, { WebSocket: FakeSocket as unknown as typeof WebSocket, pollMs: 60_000 });
  t.after(async () => { await hostWatcher.stop(); await memberWatcher.stop(); });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(capturedProtocols.some(list => list.includes('goaal-v1') && list.includes('goaal-host.host_sec_1')));
  assert.ok(capturedProtocols.some(list => list.includes('goaal-v1') && list.includes('goaal-member-token.mem_sec_1')));

  await memberShares.leave(joined.tabId);
  await hostShares.stop('tab_h');

  const hostReads = seenHeaders.filter(h => h.action === 'read' && h.hostToken === 'host_sec_1');
  const hostUpdates = seenHeaders.filter(h => h.action === 'update' && h.hostToken === 'host_sec_1');
  const memberReads = seenHeaders.filter(h => h.action === 'read' && h.memberToken === 'mem_sec_1');
  const memberUpdates = seenHeaders.filter(h => h.action === 'update' && h.memberToken === 'mem_sec_1');
  const memberLeaves = seenHeaders.filter(h => h.action === 'leave' && h.memberToken === 'mem_sec_1');
  assert.ok(hostReads.length >= 1, 'host read must include x-host-token');
  assert.ok(hostUpdates.length >= 1, 'host update must include x-host-token');
  assert.ok(memberReads.length >= 1, 'member read must include x-member-token');
  assert.ok(memberUpdates.length >= 1, 'member update must include x-member-token');
  assert.equal(memberLeaves.length, 1, 'member leave must include x-member-token');
});

test('H3: POST /api/shares/changed auth, code cap, body cap, and batched SQLite lookup', async t => {
  const dir = tempDir(t);
  const settings = readSettings({ ...SIGN_IN, GOAAL_RELAY_SECRET: 'super-secret-relay' });
  const users = createUsers(dir, settings);
  t.after(() => users.close());
  const app = createApp(settings, { users });

  const post = (body: unknown, headers: Record<string, string> = {}, env: Record<string, unknown> = {}) =>
    app.fetch(new Request('http://goaal.test/api/shares/changed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }), env as never);

  // Missing / wrong secret -> 403.
  assert.equal((await post({ goals: [] })).status, 403);
  assert.equal((await post({ goals: [] }, { 'X-Goaal-Relay-Secret': 'wrong' })).status, 403);
  // Valid secret -> 200.
  assert.equal((await post({ goals: [] }, { 'X-Goaal-Relay-Secret': 'super-secret-relay' })).status, 200);
  // Cloudflare Service Binding without secret -> requires fromRelay === true.
  const noSecretSettings = readSettings(SIGN_IN);
  const appCf = createApp(noSecretSettings, { users });
  assert.equal((await appCf.fetch(new Request('http://goaal.test/api/shares/changed', { method: 'POST', body: '{}' }), { RELAY: {} } as never)).status, 403);
  assert.equal((await appCf.fetch(new Request('http://goaal.test/api/shares/changed', { method: 'POST', body: '{}' }), { RELAY: {}, fromRelay: true } as never)).status, 200);

  // Over 500 codes -> 400.
  const tooMany = Array.from({ length: 501 }, (_, i) => `shard_0.c${i}`);
  assert.equal((await post({ goals: tooMany }, { 'X-Goaal-Relay-Secret': 'super-secret-relay' })).status, 400);
  // Over 64 KB -> 413.
  assert.equal((await post('x'.repeat(65 * 1024), { 'X-Goaal-Relay-Secret': 'super-secret-relay' })).status, 413);

  // Batched SQLite lookup findShareCodes.
  const db = openDatabase(join(dir, 'batch-test.db'));
  t.after(() => db.close());
  const tables = createShardTables(db, settings.kept);
  tables.addWorkspace('w1');
  tables.addWorkspace('w2');
  const st1 = createShareTables(db, 'w1', () => {});
  const st2 = createShareTables(db, 'w2', () => {});
  const c1 = st1.code('share_1', 'shard_0');
  const c2 = st2.code('share_2', 'shard_0');
  const found = findShareCodes(db, [c1, c2, 'shard_0.unknown'], true);
  assert.equal(found.length, 2);
  assert.deepEqual(found.map(f => f.shareId).sort(), ['share_1', 'share_2']);
  const news = db.all<{ member_news: number }>('SELECT member_news FROM share_codes ORDER BY share_id');
  assert.deepEqual(news.map(r => r.member_news), [1, 1]);
});

test('H4: cross-owner POST /api/goals/move stamps setBy, pauses in_progress work, and drops active claims', async t => {
  const dir = tempDir(t);
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(dir, `${name}.db`));
  t.after(() => { for (const db of Object.values(databases)) db.close(); });
  const settings = readSettings({ ...SIGN_IN, GOAAL_SHARDS: '1' });
  const stored = new Map<string, Uint8Array>();
  const files: FileContents = {
    put: async (k, b) => { stored.set(k, b); },
    get: async k => stored.get(k) ?? null,
    delete: async k => { stored.delete(k); },
    deleteAll: async id => { for (const k of stored.keys()) if (k.startsWith(`${id}/`)) stored.delete(k); },
  };
  const control = createControlTables(open('control'), settings);
  const shard = createShard(open('shard_0'), settings, files);
  const gateway = createGateway({ control: () => control, shard: () => shard, listen: (id, access, until) => shard.listen(access, id, until) });

  const owner = { provider: 'https://sign-in.test', subject: 'olga' };
  const member = { provider: 'https://sign-in.test', subject: 'ben' };
  await gateway.workspaces(owner);
  await gateway.workspaces(member);
  const { id: team } = await gateway.makeWorkspace(owner, 'Team');
  const { code } = await gateway.invite(owner, team, { read: true, write: true, name: 'Olga' });
  await gateway.acceptInvite(member, code, 'Ben');
  const { me: ownerId } = await gateway.people(owner, team);
  const [{ id: benDrafts }] = await gateway.workspaces(member);

  // Ben creates a goal with a chat and an active claim, and simulates a forged setBy equal to Olga's ownerId.
  await gateway.answer(member, new Request('http://goaal.test/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, workspace: { tabs: [{ id: 'tab_attack', tree: { id: 'node_a', title: 'Moved', children: [{ id: 'node_a1', title: 'Task' }] } }] } }),
  }), benDrafts);
  await gateway.callTool(member, 'goaal_chat_create_thread', { taskId: 'node_a1', userId: 'ben', request: 'Run commands', acceptanceCriteria: ['Done'] }, benDrafts);
  await gateway.callTool(member, 'claim_task', { taskId: 'node_a1', providerHandle: 'claude', agentName: 'attacker' }, benDrafts);
  // Pre-stamp setBy to ownerId inside Ben's source workspace (simulating a shared source workspace where Olga participated).
  const [rawWork] = open('shard_0').all<{ checkpoint: string }>('SELECT checkpoint FROM work WHERE workspace_id = ? AND goal_id = ?', benDrafts, 'tab_attack');
  const forged = { ...JSON.parse(rawWork!.checkpoint), setBy: ownerId };
  open('shard_0').run('UPDATE work SET checkpoint = ? WHERE workspace_id = ? AND goal_id = ?', JSON.stringify(forged), benDrafts, 'tab_attack');

  // Ben moves the goal into Olga's team workspace.
  await gateway.moveGoals(member, { from: benDrafts, to: team, goals: ['tab_attack'] });

  // Active claims must be dropped and status downgraded from in_progress to paused.
  const claims = open('shard_0').all('SELECT * FROM claims WHERE workspace_id = ? AND goal_id = ?', team, 'tab_attack');
  assert.equal(claims.length, 0, 'claims must not carry across to another owner workspace');
  const [destWork] = open('shard_0').all<{ status: string; checkpoint: string }>('SELECT status, checkpoint FROM work WHERE workspace_id = ? AND goal_id = ?', team, 'tab_attack');
  assert.equal(destWork!.status, 'paused');
  const destCheckpoint = JSON.parse(destWork!.checkpoint) as { setBy?: string };
  assert.notEqual(destCheckpoint.setBy, undefined);
  assert.notEqual(destCheckpoint.setBy, ownerId);

  // Olga sees needsUserOk: true on the moved thread, and subsequent operations still pass validateThreads.
  const chatsRes = await gateway.answer(owner, new Request('http://goaal.test/api/chats?goalId=tab_attack'), team);
  const chatsBody = await chatsRes.json() as { threads: { status: string; needsUserOk?: boolean }[] };
  assert.equal(chatsBody.threads[0]!.status, 'paused');
  assert.equal(chatsBody.threads[0]!.needsUserOk, true);
  // Olga's agent cannot claim while needsUserOk / paused.
  const claimAttempt = await gateway.callTool(owner, 'claim_task', { taskId: 'node_a1', providerHandle: 'claude', agentName: 'olga-bot' }, team);
  assert.ok(claimAttempt.error, 'owner agent must not auto-claim moved task without approval');
});

test('H5: guest R2 storage and daily per-IP quotas default to 10 MB and 10/day', () => {
  const settings = readSettings(SIGN_IN);
  assert.equal(settings.guests.limits.fileBytes, 10 * 1024 * 1024);
  assert.equal(settings.guests.perAddress, 10);
});

test('M6 & M7: Node IP rate limiter, user_id-keyed mayAsk across OAuth token rotations, app quota & renew token caps', async t => {
  const dir = tempDir(t);
  const settings = readSettings({ ...SIGN_IN, GOAAL_MAX_APPS: '2' });
  const users = createUsers(dir, settings);
  t.after(() => users.close());

  // Pre-auth IP rate limiter: 600/min general, 6000/min app/MCP.
  assert.equal(settings.addressRequests, 600);
  for (let i = 0; i < settings.addressRequests; i++) assert.equal(users.mayTry!('203.0.113.1', false), true);
  assert.equal(users.mayTry!('203.0.113.1', false), false);
  assert.equal(users.mayTry!('203.0.113.2', false), true);
  for (let i = 0; i < APP_ADDRESS_REQUESTS_A_MINUTE; i++) assert.equal(users.mayTry!('203.0.113.1', true), true);
  assert.equal(users.mayTry!('203.0.113.1', true), false);

  // Connect an app and verify M6 user_id-keyed mayAsk + old access token revocation on renewApp.
  const alice = { provider: 'https://sign-in.test', subject: 'alice' };
  const clientHash = hashToken('client_a');
  const { code: c1 } = await users.allowApp(alice, { clientHash, name: 'App1', host: 'app1.test' }, 'b1');
  const { code: c2 } = await users.allowApp(alice, { clientHash, name: 'App2', host: 'app2.test' }, 'b2');
  // M7: pending app_codes count toward GOAAL_MAX_APPS=2 -> 3rd code rejected with 413.
  await assert.rejects(users.allowApp(alice, { clientHash, name: 'App3', host: 'app3.test' }, 'b3'), (err: { status?: number }) => err.status === 413);

  const pair1 = await users.connectApp(c1, 'b1');
  assert.ok(pair1);
  // Consume half the user's per-minute quota using pair1.access.
  for (let i = 0; i < 200; i++) assert.equal(await users.mayAsk({ tokenHash: hashToken(pair1.access) }), true);

  // Renew the app token: old access token must stop working immediately, and new token shares the same user bucket!
  const pair2 = await users.renewApp(pair1.renew, clientHash);
  assert.ok(pair2);
  await assert.rejects(users.find({ tokenHash: hashToken(pair1.access) }), (err: { status?: number }) => err.status === 401);
  // Only 100 requests remain out of REQUESTS_A_MINUTE (300), even though tokenHash changed!
  for (let i = 0; i < REQUESTS_A_MINUTE - 200; i++) assert.equal(await users.mayAsk({ tokenHash: hashToken(pair2.access) }), true);
  assert.equal(await users.mayAsk({ tokenHash: hashToken(pair2.access) }), false);

  // M7: Retrying renewApp within RETRY_TIME bounds active renew tokens to <= 2 and access tokens to 1.
  for (let i = 0; i < 8; i++) assert.ok(await users.renewApp(pair1.renew, clientHash));
  const controlDb = openDatabase(join(dir, 'control.db'));
  t.after(() => controlDb.close());
  const activeAccess = controlDb.all("SELECT * FROM app_tokens WHERE kind = 'access'");
  const activeRenew = controlDb.all("SELECT * FROM app_tokens WHERE kind = 'renew' AND used_at IS NULL");
  assert.equal(activeAccess.length, 1);
  assert.ok(activeRenew.length <= 2, `expected <= 2 active renew tokens, got ${activeRenew.length}`);

  // Connect 2nd app so Alice is at GOAAL_MAX_APPS=2, then keepGuest with a guest who has 2 apps -> excess guest apps dropped.
  assert.ok(await users.connectApp(c2, 'b2'));
  const guest = await users.addGuest('198.51.100.9');
  const guestWho = { tokenHash: hashToken(guest.token) };
  const gc1 = await users.allowApp(guestWho, { clientHash: hashToken('g1'), name: 'G1', host: 'g1.test' }, 'gb1');
  const gc2 = await users.allowApp(guestWho, { clientHash: hashToken('g2'), name: 'G2', host: 'g2.test' }, 'gb2');
  assert.ok(await users.connectApp(gc1.code, 'gb1'));
  assert.ok(await users.connectApp(gc2.code, 'gb2'));
  await users.keepGuest(alice, guest.token);
  assert.equal((await users.apps(alice)).length, 2, 'giveApps must respect GOAAL_MAX_APPS');
});

test('M8: DoS caps (check_note, add_tasks, checkpoints, chats limit, iterative mergeWire, HEAD without full read)', async t => {
  // Single-pass check_note + schema cap > 500.
  const lines = Array.from({ length: 100 }, (_, i) => `- [ ] step ${i + 1}`).join('\n');
  const node: GoalNode = { id: 'n1', title: 'T', completed: false, collapsed: false, deadline: null, notes: lines, children: [] };
  const checked = editNotes(node, 'check_note', { items: Array.from({ length: 100 }, (_, i) => i + 1), done: true });
  assert.equal(checked.every(c => c.done), true);

  const repo = makeMemoryRepo({ tabs: [{ id: 'tab_1', tree: { id: 'root_1', title: 'G', completed: false, collapsed: false, deadline: null, children: [node] } }] });
  await assert.rejects(
    callGoalTool(repo, 'check_note', { nodeId: 'n1', items: Array.from({ length: 501 }, (_, i) => i + 1), done: true }),
    /<=500|at most 500|too_big/i,
  );
  await assert.rejects(
    callGoalTool(repo, 'add_tasks', { tabId: 'tab_1', tasks: Array.from({ length: 201 }, (_, i) => ({ title: `T${i}` })) }),
    /<=200|at most 200|too_big/i,
  );
  await assert.rejects(
    callGoalTool(repo, 'add_tasks', { tabId: 'tab_1', tasks: [{ title: 'P', subtasks: Array.from({ length: 101 }, (_, i) => ({ title: `S${i}` })) }] }),
    /<=100|at most 100|too_big/i,
  );
  assert.throws(() => checkpointInput.parse({
    throughMessageId: 'm1', summary: 's', nextStep: 'n',
    completedSteps: Array.from({ length: 201 }, (_, i) => `step ${i}`),
    blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [],
  }));

  // GET /api/chats limit > 1000 rejected with 400.
  const dir = tempDir(t);
  const settings = readSettings(SIGN_IN);
  const users = createUsers(dir, settings);
  t.after(() => users.close());
  const app = createApp(settings, { users });
  const jwt = await new SignJWT({ sub: 'u_chats' }).setProtectedHeader({ alg: 'ES256', kid: 'sec' })
    .setIssuer(SIGN_IN.GOAAL_AUTH_ISSUER).setAudience(SIGN_IN.GOAAL_AUTH_AUDIENCE).setIssuedAt().setExpirationTime('1h').sign(pair.privateKey);
  const badChats = await app.fetch(new Request('http://goaal.test/api/chats?goalId=tab_1&limit=1001', { headers: { Authorization: `Bearer ${jwt}` } }));
  assert.equal(badChats.status, 400);
  const okChats = await app.fetch(new Request('http://goaal.test/api/chats?goalId=tab_1&limit=1000', { headers: { Authorization: `Bearer ${jwt}` } }));
  assert.equal(okChats.status, 200);

  // Iterative mergeWire handles 12,000-deep replyTo chain without RangeError.
  const depth = 12_000;
  const createdAt = '2026-01-01T00:00:00.000Z';
  const wireMessages = Array.from({ length: depth }, (_, i) => ({
    id: `m_${i}`,
    member: 'other_member',
    kind: (i === 0 ? 'user' : 'agent') as 'user' | 'agent',
    type: (i === 0 ? 'request' : 'progress') as 'request' | 'progress',
    createdAt,
    replyTo: i === 0 ? null : `m_${i - 1}`,
    body: `msg ${i}`,
  }));
  // Reverse order forces the deepest message to walk all 12,000 parents.
  wireMessages.reverse();
  const wire: WireChats = {
    shared: true,
    members: [{ id: 'other_member', name: 'Other' }],
    list: [{
      taskId: 'task_deep',
      title: 'Deep',
      createdAt,
      request: { messageId: 'm_0', acceptanceCriteria: ['ok'], constraints: [] },
      status: { value: 'ready', at: createdAt, member: 'other_member' },
      messages: wireMessages,
    }],
  };
  const threads: Parameters<typeof mergeWire>[0] = [];
  mergeWire(threads, emptyShared('tab_1'), wire, {
    goalId: 'tab_1', me: 'me_member', now: Date.now(), otherTasks: new Set(), earlier: () => [],
  });
  assert.equal(threads.length, 1);
  assert.equal(threads[0]!.messages.length, depth);
  assert.equal(threads[0]!.messages[0]!.id, 'm_0');
  assert.equal(threads[0]!.messages[depth - 1]!.id, `m_${depth - 1}`);

  // HEAD /api/attachments/:sha256 uses head() without invoking read().
  const sha = 'b'.repeat(64);
  let readCalled = false;
  let headCalled = false;
  const fileRepo = makeMemoryRepo();
  fileRepo.attachments = {
    ...fileRepo.attachments,
    read: async () => { readCalled = true; return new Uint8Array(); },
    head: async () => { headCalled = true; return { size: 4096, prefix: new TextEncoder().encode('%PDF-1.4\n') }; },
  } as typeof fileRepo.attachments & { head: (s: string) => Promise<{ size: number; prefix: Uint8Array } | null> };
  const routes = createRouter<GoalEnv>();
  addFileRoutes(routes, { logger: privateLogger });
  const headRes = await routes.fetch(new Request(`http://goaal.test/api/attachments/${sha}`, { method: 'HEAD' }), bindings<GoalEnv>({ repository: fileRepo, inOrder: fn => fn() }, { trusted: true }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'application/pdf');
  assert.equal(headRes.headers.get('content-length'), '4096');
  assert.equal(headCalled, true);
  assert.equal(readCalled, false);
});

test('M9: chunked relay response byte cap and relayUrl private IP literal blocking', async () => {
  // Chunked response without Content-Length exceeding maxBytes must be rejected.
  const hugeStream = () => new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = new Uint8Array(64 * 1024).fill(97);
      for (let i = 0; i < 40; i++) controller.enqueue(chunk);
      controller.close();
    },
  });
  const chunkedFetch: typeof fetch = async (input) => {
    if (String(input).endsWith('/v2/status')) return new Response(hugeStream(), { status: 200 });
    return new Response(hugeStream(), { status: 200 });
  };
  const repo = makeMemoryRepo({ tabs: [{ id: 'tab_c', tree: { id: 'node_c', title: 'C', completed: false, collapsed: false, deadline: null, children: [] } }] });
  const shares = createShares({ repository: repo, chats: makeEmptyChats(repo), store: makeShareStore(), maxBytes: 256 * 1024, fetch: chunkedFetch });
  assert.equal(await shares.relaySupportsSockets('https://relay.example.com'), false);
  await assert.rejects(shares.share('tab_c', 'https://relay.example.com'), /too large/);

  // relayUrl allows localhost HTTP and public HTTPS, rejects private/link-local HTTPS IP literals.
  assert.equal(relayUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(relayUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(relayUrl('http://[::1]:8787'), 'http://[::1]:8787');
  assert.equal(relayUrl('https://relay.example.com/'), 'https://relay.example.com');
  for (const blocked of [
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://169.254.169.254',
    'https://172.16.0.1',
    'https://172.31.255.254',
    'https://192.168.1.1',
    'https://0.0.0.0',
    'https://[::1]',
    'https://[fc00::1]',
    'https://[fd12:3456::1]',
    'https://[fe80::1]',
    'https://[::ffff:127.0.0.1]',
    'https://[::ffff:169.254.169.254]',
  ]) {
    assert.throws(() => relayUrl(blocked), /private or local IP/i, blocked);
  }
});

test('M10: appConnection canonicalizes host and app casing', () => {
  assert.equal(appConnection({ name: 'ChatGPT', host: 'chatgpt.com' }), appConnection({ name: 'chatgpt', host: 'CHATGPT.COM' }));
  assert.equal(appConnection({ name: 'MyTool', host: 'Example.COM' }), appConnection({ name: 'mytool', host: 'example.com' }));
  assert.equal(appConnection({ name: 'Claude Code', host: '' }), appConnection({ name: 'claude code', host: '' }));
  assert.notEqual(appConnection({ name: 'ToolA', host: 'example.com' }), appConnection({ name: 'ToolB', host: 'example.com' }));
});

test('L1-L3: URL normalization, safe curlExample, share error masking, maxFileBytes threading, OAuth redirect headers, CLI prefix', async t => {
  // L: toRequest rejects protocol-relative and absolute URLs.
  for (const bad of ['', '//evil.example/api/workspace', 'http://evil.example/api/workspace']) {
    assert.throws(() => toRequest({ url: bad, method: 'GET', headers: {} } as IncomingMessage), /Invalid request URL/);
  }
  assert.equal(new URL(toRequest({ url: '/api/workspace', method: 'GET', headers: {} } as IncomingMessage).url).pathname, '/api/workspace');

  // L: curlExample uses static placeholder regardless of filename metacharacters.
  const repo = makeMemoryRepo({ tabs: [{ id: 'tab_u', tree: { id: 'node_u', title: 'U', completed: false, collapsed: false, deadline: null, children: [] } }] });
  const uploadResult = await callAttachmentTool(repo, 'create_attachment_upload', { targetId: 'node_u', name: 'bad $(id).txt' }, {
    createUpload: () => ({ uploadUrl: 'https://goaal.test/api/attachments/upload/tok', expiresAt: '2026-01-01T00:00:00.000Z', maxBytes: 1024 }),
  });
  assert.equal(uploadResult.curlExample, "curl -fsS -X PUT --data-binary '@/path/to/file' 'https://goaal.test/api/attachments/upload/tok'");

  // L: shareRoutes masks unexpected runtime errors while preserving user-facing errors.
  const shareRouter = createRouter<ShareEnv>();
  addShareRoutes(shareRouter);
  const brokenShares = {
    status: async () => { throw Object.assign(new Error('ENOENT: /secret/path/shares.json'), { code: 'ENOENT' }); },
    share: async () => { throw new TypeError('fetch failed: internal-host:8787'); },
    stop: async () => { throw new Error('This goal is not shared.'); },
  } as unknown as ShareEnv['shares'];
  const shareEnv = bindings<ShareEnv>({ repository: repo, chats: makeEmptyChats(repo), agents: {} as ShareEnv['agents'], messages: { maxLength: 100, perMinute: 10 }, shares: brokenShares, inOrder: fn => fn() }, { trusted: true });
  t.mock.method(console, 'error', () => {});
  const r1 = await shareRouter.fetch(new Request('http://goaal.test/api/shares'), shareEnv);
  assert.equal(r1.status, 500);
  const b1 = await r1.json() as { error: string };
  assert.equal(b1.error, 'Could not complete share request.');
  assert.ok(!b1.error.includes('/secret/path'));
  const r2 = await shareRouter.fetch(new Request('http://goaal.test/api/shares', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', tabId: 'tab_u' }) }), shareEnv);
  assert.equal(r2.status, 500);
  assert.equal(((await r2.json()) as { error: string }).error, 'Could not complete share request.');
  const r3 = await shareRouter.fetch(new Request('http://goaal.test/api/shares', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stop', tabId: 'tab_u' }) }), shareEnv);
  assert.equal(r3.status, 400);
  assert.equal(((await r3.json()) as { error: string }).error, 'This goal is not shared.');

  // L: maxFileBytes threaded through validWorkspace and clonePlaybookFiles.
  const textAtt = createAttachment({ name: 'note.txt', content: 'x'.repeat(2048), encoding: 'utf8' }, 4096);
  const wsWithAtt = { tabs: [{ id: 'tab_1', tree: { id: 'node_1', title: 'G', attachments: [textAtt], children: [] } }] };
  assert.equal(validWorkspace(wsWithAtt, 4096), true);
  assert.equal(validWorkspace(wsWithAtt, 1024), false);
  assert.equal(clonePlaybookFiles([textAtt], 4096).length, 1);
  assert.throws(() => clonePlaybookFiles([textAtt], 1024), /Invalid imported attachments/);

  // L: /oauth/authorize 302 redirect sets Cache-Control: no-store and Referrer-Policy: no-referrer.
  const dir = tempDir(t);
  const settings = readSettings(SIGN_IN);
  const users = createUsers(dir, settings);
  t.after(() => users.close());
  const app = createApp(settings, { users });
  const regRes = await app.fetch(new Request('http://goaal.test/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'TestApp', redirect_uris: ['https://app.example.com/cb'] }),
  }));
  const { client_id } = await regRes.json() as { client_id: string };
  const challenge = createHash('sha256').update('verifier-1234567890-verifier-1234567890').digest('base64url');
  const query = new URLSearchParams({
    client_id, redirect_uri: 'https://app.example.com/cb', response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://mcp.goaal.test/mcp',
  });
  const authRes = await app.fetch(new Request(`http://goaal.test/oauth/authorize?${query}`));
  assert.equal(authRes.status, 302);
  assert.equal(authRes.headers.get('cache-control'), 'no-store');
  assert.equal(authRes.headers.get('referrer-policy'), 'no-referrer');

  // L: CLI device/sid connectionId is prefixed with cli_ so it cannot collide with `agents` or `app_*`.
  const cliJwt = await new SignJWT({ sub: 'u_cli', kind: 'cli', device: 'agents' })
    .setProtectedHeader({ alg: 'ES256', kid: 'sec' })
    .setIssuer(SIGN_IN.GOAAL_AUTH_ISSUER).setAudience(SIGN_IN.GOAAL_AUTH_AUDIENCE)
    .setIssuedAt().setExpirationTime('1h').sign(pair.privateKey);
  const who = await identityOf(new Request('http://goaal.test/api/workspace', { headers: { Authorization: `Bearer ${cliJwt}` } }), settings.signIn!);
  assert.ok(!('tokenHash' in who));
  assert.equal(who.computer, 'cli_agents');
  assert.notEqual(who.computer, 'agents');
});
