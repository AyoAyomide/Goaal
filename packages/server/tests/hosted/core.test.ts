import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, goal, person, randomUser, tokenFor } from './helpers.ts';
import worker from '../../src/hosted/index.ts';

const stubOf = (user: string) => env.USERS.get(env.USERS.idFromName(`user:${user}`));

afterEach(() => vi.restoreAllMocks());

describe('sign-in', () => {
  it('says what it is without a sign-in, and nothing else', async () => {
    expect(await call(null, 'GET', 'info')).toMatchObject({ status: 200, body: { app: 'goaal', hosted: true, apiVersion: 3 } });
    for (const [method, path] of [['GET', 'workspace'], ['PUT', 'workspace'], ['GET', 'goal-history?goalId=tab_a']]) expect((await call(null, method, path)).status).toBe(401);
    expect((await call(null, 'GET', 'shares')).status).toBe(404);
  });

  it('refuses every token that is not a current one from the sign-in service, for this app', async () => {
    const user = randomUser();
    const good = await tokenFor(user);
    const [header, body, signature] = good.split('.');
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const claims = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    const bad: Record<string, string> = {
      'an old token': await tokenFor(user, { expires: -30 }),
      'another issuer': await tokenFor(user, { issuer: 'https://evil.test' }),
      'another app': await tokenFor(user, { audience: 'other-app' }),
      'another key': await tokenFor(user, { key: env.OTHER_PRIVATE_KEY }),
      'a changed user': [header, encode({ ...claims, sub: 'someone_else' }), signature].join('.'),
      'no signature': `${encode({ alg: 'none' })}.${body}.`,
      'no user': await tokenFor(''),
      'a very long user': await tokenFor('x'.repeat(129)),
      'not a token': 'sam',
    };
    for (const [name, token] of Object.entries(bad)) expect((await call(token, 'GET', 'workspace')).status, name).toBe(401);
    expect((await call(good, 'GET', 'workspace')).status).toBe(200);
  });

  it('refuses everyone while sign-in is not set up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const token = await tokenFor(randomUser());
    const request = () => new Request('https://core.test/api/workspace', { headers: { Authorization: `Bearer ${token}` } });
    for (const missing of ['AUTH_ISSUER', 'AUTH_AUDIENCE', 'AUTH_KEYS']) expect((await worker.fetch(request(), { ...env, [missing]: '' })).status, missing).toBe(503);
  });

  it('does not call a sign-in wrong when its keys cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('down', { status: 500 }));
    const request = new Request('https://core.test/api/workspace', { headers: { Authorization: `Bearer ${await tokenFor(randomUser())}` } });
    expect((await worker.fetch(request, { ...env, AUTH_KEYS: '', AUTH_KEYS_URL: 'https://sign-in.test/keys' })).status).toBe(503);
  });
});

describe('one user cannot reach another', () => {
  it('keeps goals, history and tools apart', async () => {
    const [ann, ben] = [await person(), await person()];
    await ann.save(0, { tabs: [goal('secret', 'Secret plan', [{ id: 'node_task', title: 'Hidden' }])] });
    await ann.tool('rename_goal', { tabId: 'tab_secret', title: 'Secret plan 2' });
    const [version] = (await ann.api('GET', 'goal-history?goalId=tab_secret')).body.versions;

    expect(await ben.read()).toEqual({ revision: 0, workspace: null });
    expect((await ben.api('GET', 'goal-history?goalId=tab_secret')).status).toBe(404);
    expect((await ben.api('GET', `goal-history?goalId=tab_secret&version=${version.id}`)).status).toBe(404);
    await expect(ben.tool('get_goal_map', { tabId: 'tab_secret' })).rejects.toThrow(/not found/i);
    expect((await ben.api('PUT', 'workspace', { revision: 2, restore: { goalId: 'tab_secret', version: version.id } })).status).toBe(409);
    // The same goal ID in two accounts is two goals.
    expect((await ben.save(0, { tabs: [goal('secret', 'Mine')] })).status).toBe(200);
    expect((await ann.read()).workspace.tabs[0].tree.title).toBe('Secret plan 2');
  });

  it('ignores a user named anywhere but in the token', async () => {
    const [ann, ben] = [await person(), await person()];
    await ann.save(0, { tabs: [goal('secret')] });
    const headers = { 'x-user-id': ann.user, 'x-goaal-user': ann.user, cookie: `user=${ann.user}` };
    expect((await ben.api('GET', `workspace?user=${ann.user}&userId=${ann.user}`, undefined, headers)).body.workspace).toBeNull();
    await ben.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('mine')] }, userId: ann.user, user: ann.user }, headers);
    expect((await ann.read()).workspace.tabs.map(tab => tab.id)).toEqual(['tab_secret']);
  });
});

describe('saving goals', () => {
  it('gives back what was saved, with IDs, and also odd text and unknown fields', async () => {
    const sam = await person();
    const tree = { id: 'node_a', future: { kept: true }, title: 'Zoë 👍 \ud83d', notes: '\uFEFFstart\0end "quotes" ?', children: [{ id: 'node_b', title: '日本語', completed: true, deadline: null }] };
    const saved = await sam.save(0, { tabs: [{ id: 'tab_a', tree }] } as never);
    expect(saved.status).toBe(200);
    expect(saved.body.revision).toBe(1);
    const read = await sam.read();
    expect(read).toEqual(saved.body);
    expect(JSON.stringify(read.workspace)).toBe(JSON.stringify(saved.body.workspace));
    expect(read.workspace.tabs[0].tree).toMatchObject(tree);
    expect(read.workspace.tabs[0].tree.children![0].shortId).toMatch(/^gl_[a-z]{3}1$/);
  });

  it('merges saves to different goals, and refuses the second save to the same goal', async () => {
    const sam = await person();
    const { body: { revision, workspace } } = await sam.save(0, { tabs: [goal('a'), goal('b')] });
    const [phone, computer] = [structuredClone(workspace), structuredClone(workspace)];
    phone.tabs[0].tree.title = 'From the phone';
    computer.tabs[1].tree.title = 'From the computer';
    const answers = await Promise.all([
      sam.save(revision, phone, { goals: ['tab_a'], order: false }),
      sam.save(revision, computer, { goals: ['tab_b'], order: false }),
    ]);
    expect(answers.map(answer => answer.status)).toEqual([200, 200]);
    expect((await sam.read()).workspace.tabs.map(tab => tab.tree.title)).toEqual(['From the phone', 'From the computer']);

    phone.tabs[1].tree.title = 'Too late';
    const late = await sam.save(revision, phone, { goals: ['tab_b'], order: false });
    expect(late.status).toBe(409);
    expect(late.body.workspace.tabs[1].tree.title).toBe('From the computer');
  });

  it('loses nothing when many agents and pages save at once', async () => {
    const sam = await person();
    const { tabId } = await sam.tool('create_goal', { title: 'Busy' });
    const first = await sam.read();
    const adds = Array.from({ length: 25 }, (_, index) => sam.tool('add_task', { tabId, title: `Task ${index}` }));
    const page = structuredClone(first.workspace);
    page.tabs.push(goal('page') as never);
    const [saved] = await Promise.all([sam.save(first.revision, page, { goals: ['tab_page'], order: false }), ...adds]);
    expect(saved.status).toBe(200);
    const { workspace, revision } = await sam.read();
    expect(revision).toBe(first.revision + 26);
    const tasks = workspace.tabs.find(tab => tab.id === tabId)!.tree.children!;
    expect(new Set(tasks.map(task => task.title)).size).toBe(25);
    expect(new Set(tasks.map(task => task.shortId)).size).toBe(25);
    expect(workspace.tabs.some(tab => tab.id === 'tab_page')).toBe(true);
  });

  it('writes only the tasks that changed, and nothing when nothing did', async () => {
    const sam = await person();
    const children = Array.from({ length: 50 }, (_, index) => ({ id: `node_t${index}`, title: `Task ${index}` }));
    const { body } = await sam.save(0, { tabs: [goal('a', 'A', children)] });
    expect((await sam.save(1, body.workspace)).body.revision).toBe(1);
    await runInDurableObject(stubOf(sam.user), async (_, state) => {
      state.storage.sql.exec("CREATE TABLE seen (id TEXT); CREATE TRIGGER watch AFTER UPDATE ON tasks BEGIN INSERT INTO seen VALUES (new.id); END");
    });
    await sam.tool('rename_node', { nodeId: 'node_t7', title: 'Changed' });
    await runInDurableObject(stubOf(sam.user), async (_, state) => {
      expect(state.storage.sql.exec('SELECT id FROM seen').toArray()).toEqual([{ id: 'node_t7' }]);
    });
  });

  it('refuses bodies that are not goals', async () => {
    const sam = await person();
    expect((await sam.api('PUT', 'workspace', 'not json')).status).toBe(400);
    expect((await sam.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [] } })).status).toBe(400);
    expect((await sam.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } }, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await sam.api('DELETE', 'workspace')).status).toBe(405);
    expect((await sam.read()).revision).toBe(0);
  });
});

describe('goal history', () => {
  it('lists, previews and restores a version, and a deleted goal leaves nothing', async () => {
    const sam = await person();
    await sam.save(0, { tabs: [goal('a', 'First', [{ id: 'node_x', title: 'Details', notes: 'Original' }]), goal('b')] });
    await sam.tool('delete_node', { nodeId: 'node_x' });
    const [version] = (await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions;
    const preview = (await sam.api('GET', `goal-history?goalId=tab_a&version=${version.id}`)).body;
    expect(preview.tree.children[0].notes).toBe('Original');
    const restore = { revision: preview.revision, restore: { goalId: 'tab_a', version: version.id } };
    const answers = await Promise.all([sam.api('PUT', 'workspace', restore), sam.api('PUT', 'workspace', restore)]);
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409]);
    expect((await sam.read()).workspace.tabs[0].tree).toEqual(preview.tree);

    await sam.tool('close_goal', { tabId: 'tab_a' });
    await runInDurableObject(stubOf(sam.user), async (_, state) => {
      for (const table of ['versions', 'tasks']) expect(state.storage.sql.exec(`SELECT * FROM ${table} WHERE goal_id = 'tab_a'`).toArray(), table).toEqual([]);
    });
  });
});

describe('limits', () => {
  it('stops new goals and tasks at the limit, but still lets people edit and delete', async () => {
    const sam = await person();
    const goals = Array.from({ length: 12 }, (_, index) => goal(`g${index}`));
    await sam.save(0, { tabs: goals });
    await expect(sam.tool('create_goal', { title: 'One more' })).rejects.toThrow(/12 goals/);
    expect((await sam.save(1, { tabs: [...goals, goal('more')] })).status).toBe(413);
    await sam.tool('rename_goal', { tabId: 'tab_g1', title: 'Still works' });
    await sam.tool('close_goal', { tabId: 'tab_g2' });
    await sam.tool('create_goal', { title: 'Fits again' });

    const ben = await person();
    const children = Array.from({ length: 400 }, (_, index) => ({ id: `node_t${index}`, title: 'Task' }));
    expect((await ben.save(0, { tabs: [goal('a', 'A', children)] })).status).toBe(200);
    await expect(ben.tool('add_task', { title: 'One more' })).rejects.toThrow(/400 tasks/);
    await ben.tool('delete_node', { nodeId: 'node_t0' });
    await ben.tool('add_task', { title: 'Fits again' });
  });

  it('saves a goal of the largest size with its history, and refuses a larger one', async () => {
    const sam = await person();
    // Text that hardly gets smaller when compressed.
    const noise = () => Array.from(crypto.getRandomValues(new Uint8Array(14_900)), byte => byte.toString(36)).join('').slice(0, 19_900);
    const children = Array.from({ length: 77 }, (_, index) => ({ id: `node_t${index}`, title: 'Task', notes: noise() }));
    expect((await sam.save(0, { tabs: [goal('a', 'Big', children)] })).status).toBe(200);
    await sam.tool('rename_goal', { title: 'Big, changed' });
    expect((await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions).toHaveLength(1);
    const more = [...children, ...Array.from({ length: 5 }, (_, index) => ({ id: `node_m${index}`, title: 'More', notes: noise() }))];
    const refused = await sam.save(2, { tabs: [goal('a', 'Big', more)] });
    expect(refused.status).toBe(413);
    expect(refused.body.error).toMatch(/exceeds 1.5 MB/);
    expect((await sam.save(2, { tabs: [goal('a'), goal('b', 'x'.repeat(3 * 1024 * 1024))] })).status).toBe(413);
    expect((await sam.read()).revision).toBe(2);
  });

  it('answers 429 for a user or an address with too many requests', async () => {
    const token = await tokenFor(randomUser());
    const full = { limit: async () => ({ success: false }) } as RateLimit;
    const request = () => new Request('https://core.test/api/workspace', { headers: { Authorization: `Bearer ${token}` } });
    expect((await worker.fetch(request(), { ...env, USER_LIMITER: full })).status).toBe(429);
    expect((await worker.fetch(request(), { ...env, REQUEST_LIMITER: full })).status).toBe(429);
  });
});

describe('web pages and logs', () => {
  it('answers only the allowed web apps', async () => {
    const sam = await person();
    const headers = { Origin: 'https://goaal.app' };
    const preflight = await SELF.fetch('https://core.test/api/workspace', { method: 'OPTIONS', headers });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-headers')).toMatch(/Authorization/);
    const allowed = await sam.api('GET', 'workspace', undefined, headers);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://goaal.app');
    // A page can also read why it was refused.
    expect((await call(null, 'GET', 'workspace', undefined, headers)).headers.get('access-control-allow-origin')).toBe('https://goaal.app');
    for (const origin of ['https://evil.test', 'null', 'https://goaal.app.evil.test']) {
      const refused = await sam.api('GET', 'workspace', undefined, { Origin: origin });
      expect(refused.status).toBe(403);
      expect(refused.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('keeps users, tokens and goal text out of the logs', async () => {
    const lines: string[] = [];
    for (const kind of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); });
    const sam = await person();
    await sam.save(0, { tabs: [goal('private', 'Very private')] });
    await sam.api('GET', 'goal-history?goalId=tab_private');
    await sam.api('GET', `secret-${sam.user}`);
    await expect(sam.tool('get_goal_map', { tabId: 'private_goal' })).rejects.toThrow(/private_goal/);
    // Damaged goals: an error nobody expected.
    await runInDurableObject(stubOf(sam.user), async (_, state) => { state.storage.sql.exec("UPDATE tasks SET extra = 'private text that is not JSON'"); });
    expect((await sam.api('GET', 'workspace')).body).toEqual({ error: 'Could not read your goals.' });
    const all = lines.join('\n');
    expect(all).toContain('"route":"/api/workspace"');
    expect(all).toContain('GET /api/workspace failed: SyntaxError');
    for (const secret of [sam.user, sam.token, 'private']) expect(all).not.toContain(secret);
  });
});
