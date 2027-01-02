// A stand-in for Goaal's server with sign-in, for tests of Drafts, workspaces, folders and access. It answers in the page,
// from memory, as the API says, so a test can also change the access of someone, or turn the server off.
import type { BrowserContext, Page, Route } from '@playwright/test';

export const SITE = 'https://goaal.test';
const API = 'https://api.goaal.test';
const SIGN_IN = 'https://account.goaal.test';

export interface FakeGoal { id: string; tree: any; folderId?: string }
interface Member { id: string; name: string; role: 'owner' | 'member'; read: boolean; write: boolean; joinedAt: string }
export interface FakePlace {
  id: string; name: string; kind: 'drafts' | 'workspace'; members: Member[]; revision: number;
  workspace: { tabs: FakeGoal[]; folders?: { id: string; name: string }[] };
}
interface Invite { id: string; code: string; place: string; from: string; read: boolean; write: boolean; createdAt: string; expiresAt: string }

export const SAM = `u${'1'.repeat(32)}`;
export const KIM = `u${'2'.repeat(32)}`;
const NOW = '2026-06-01T10:00:00.000Z';
const LATER = '2026-06-08T10:00:00.000Z';

const CODES = ['xnc', 'gyn', 'bqv', 'pqg', 'kfm', 'wbd', 'zhc', 'tvr'];
let count = 0;
// As the server gives it, so that the page has nothing to add.
export function fakeGoal(title: string, folderId?: string): FakeGoal {
  const code = CODES[count++ % CODES.length]!;
  return { id: `tab_${count}_${code}`, tree: { id: `node_${count}_${code}`, title, children: [], code, shortId: `gl_${code}` }, ...(folderId ? { folderId } : {}) };
}

export class FakeServer {
  places: FakePlace[] = [];
  invites: Invite[] = [];
  // What was asked: "PUT /api/workspace w_team".
  asked: string[] = [];
  calls: { place: string; name: string; input: any }[] = [];
  // What each computer, app or key may do, by place and then by its ID. Without one, as much as its person.
  limits: Record<string, Record<string, { read: boolean; write: boolean }>> = {};
  agentsSince: string | null = null;
  computers: { id: string; device?: string; label: string; createdAt: number; lastUsedAt: number }[] = [];
  apps: { id: string; connection?: string; name: string; host: string; since: string; usedAt: string; workspace: string }[] = [];
  // Without an answer, as with no connection.
  down = false;
  // Only for these paths.
  downFor: RegExp | null = null;
  hasWorkspaces = true;
  max = 5;
  guest: FakeGoal[] | null = null;
  chats: object[] = [];

  constructor() { for (const id of [SAM, KIM]) this.drafts(id); }

  private owner = (id: string, name = ''): Member => ({ id, name, role: 'owner', read: true, write: true, joinedAt: NOW });
  private drafts(id: string): void { this.places.push({ id: `d_${id.slice(1, 5)}`, name: '', kind: 'drafts', members: [this.owner(id)], revision: 1, workspace: { tabs: [] } }); }
  draftsOf(id = SAM): FakePlace { return this.places.find(place => place.kind === 'drafts' && place.members[0]!.id === id)!; }

  add(id: string, name: string, tabs: FakeGoal[] = [], { owner = SAM, ownerName = '', folders = [] as { id: string; name: string }[], members = [] as Partial<Member>[] } = {}): FakePlace {
    const place: FakePlace = {
      id, name, kind: 'workspace', revision: 1, workspace: { tabs, folders },
      members: [this.owner(owner, ownerName), ...members.map(member => ({ id: KIM, name: 'Kim', role: 'member' as const, read: true, write: true, joinedAt: NOW, ...member }))],
    };
    this.places.push(place);
    return place;
  }
  change(place: FakePlace, workspace: FakePlace['workspace']): void { Object.assign(place, { workspace, revision: place.revision + 1 }); }
  titles = (place: FakePlace): string[] => place.workspace.tabs.map(({ tree }) => tree.title);

  private view(place: FakePlace, person: string) {
    const { role, read, write } = place.members.find(({ id }) => id === person)!;
    return { id: place.id, name: place.name, kind: place.kind, role, read, write, people: place.members.length, goals: read ? place.workspace.tabs.length : null, ...(place.kind === 'drafts' && role === 'member' ? { owner: place.members[0]!.name } : {}) };
  }
  private people(place: FakePlace, me: string) {
    return { me, people: place.members, invites: place.members[0]!.id === me ? this.invites.filter(invite => invite.place === place.id).map(({ code: _, place: __, from: ___, ...invite }) => invite) : [] };
  }

  private connections(place: string, method: string, id: string | undefined, body: any) {
    const limits = this.limits[place] ??= {};
    if (method === 'PUT') { if (body.read && body.write) delete limits[id!]; else limits[id!] = body; }
    return { json: { connections: Object.entries(limits).map(([one, may]) => ({ id: one, ...may })) } };
  }

  answer(method: string, path: string, header: (name: string) => string, body: any): { status?: number; json: any; access?: string } {
    const no = (status: number, code: string) => ({ status, json: { error: `The server says ${code}.`, code } });
    if (path === '/api/info') return { json: { app: 'goaal', guests: true, guestDays: 30, relay: null, mcp: 'https://mcp.goaal.test', ...(this.hasWorkspaces ? { workspaces: true } : {}) } };
    if (path === '/api/guest' && method === 'POST') { this.guest = []; return { json: { token: 'guest-token' } }; }
    const token = header('authorization').replace('Bearer ', '');
    if (token === 'guest-token') {
      if (!this.guest) return { status: 401, json: { error: 'Gone' } };
      if (path === '/api/account') return { json: { workspaces: [{ id: 'g_1', name: '', role: 'owner' }] } };
      if (path === '/api/workspace') {
        if (method === 'PUT') this.guest = body.workspace.tabs;
        return { json: { revision: 1 + this.asked.length, workspace: { tabs: this.guest } }, access: 'owner' };
      }
      if (path === '/api/invites/look') return no(403, 'sign-in');
      if (path === '/api/agents') return { json: { since: this.agentsSince } };
      if (path === '/api/apps') return { json: { apps: this.apps } };
      if (path.startsWith('/api/workspaces/g_1/connections')) return this.connections('g_1', method, path.split('/')[5], body);
      return { status: 404, json: {} };
    }
    const me = token.replace('token-', '');
    if (![SAM, KIM].includes(me)) return { status: 401, json: { error: 'Sign in' } };
    const mine = this.places.filter(place => place.members.some(({ id }) => id === me));
    if (path === '/api/guest/keep') {
      const drafts = this.draftsOf(me);
      this.change(drafts, { tabs: [...drafts.workspace.tabs, ...this.guest ?? []] });
      this.guest = null;
      return { json: { kept: true } };
    }
    if (path === '/api/account') return { json: { workspaces: mine.map(({ id, name, members }) => ({ id, name, role: members[0]!.id === me ? 'owner' : 'member' })) } };
    if (path === '/api/apps' && method === 'GET') return { json: { apps: this.apps } };
    if (path === '/api/apps') {
      this.apps.push({ id: `app_${this.apps.length}`, name: 'Helper', host: 'helper.test', since: NOW, usedAt: NOW, workspace: header('goaal-workspace') || this.draftsOf(me).id });
      return { json: { url: `${SITE}/connected` } };
    }
    if (path === '/api/news/ticket') {
      const place = header('goaal-workspace') || this.draftsOf(me).id;
      return { json: { ticket: `ticket-${place}-${this.asked.filter(one => one === `POST ${path} ${place}`).length}` } };
    }
    if (path === '/api/agents') return { json: { since: this.agentsSince } };
    if (path === '/api/seen-agents') return { json: { agents: [] } };

    if (path.startsWith('/api/workspaces') || path.startsWith('/api/invites')) {
      if (!this.hasWorkspaces) return { status: 404, json: { error: 'Not found' } };
      const [, , , id = '', kind, part] = path.split('/');
      if (path === '/api/workspaces' && method === 'GET') return { json: { workspaces: mine.map(place => this.view(place, me)), max: this.max } };
      if (path === '/api/workspaces') {
        if (mine.filter(place => place.kind === 'workspace').length >= this.max) return no(413, 'max');
        return { json: { workspace: this.view(this.add(`w_new${this.places.length}`, body.name, [], { owner: me }), me) } };
      }
      if (path.startsWith('/api/invites')) {
        const invite = this.invites.find(({ code }) => code === body.code);
        const place = invite && this.places.find(one => one.id === invite.place);
        if (!invite || !place) return no(404, 'invite');
        if (id === 'look') return { json: { workspace: place.name, kind: place.kind, from: invite.from, read: invite.read, write: invite.write, expiresAt: invite.expiresAt } };
        if (place.members.some(member => member.id === me)) return no(409, 'already');
        place.members.push({ id: me, name: body.name, role: 'member', read: invite.read, write: invite.write, joinedAt: NOW });
        this.invites = this.invites.filter(one => one !== invite);
        return { json: { workspace: this.view(place, me) } };
      }
      const place = mine.find(one => one.id === id);
      if (!place) return no(404, 'no-workspace');
      const isOwner = place.members[0]!.id === me;
      if (!kind && method === 'PUT') { if (!isOwner) return no(403, 'owner-only'); place.name = body.name; return { json: { workspace: this.view(place, me) } }; }
      if (!kind) {
        if (!isOwner) return no(403, 'owner-only');
        if (body.name !== place.name) return no(409, 'name');
        this.places = this.places.filter(one => one !== place);
        return { json: { deleted: true } };
      }
      if (kind === 'connections') return this.connections(place.id, method, part, body);
      if (kind === 'people' && method === 'GET') return { json: this.people(place, me) };
      if (kind === 'people' && method === 'PUT') {
        const member = place.members.find(one => one.id === part)!;
        if (!isOwner && (part !== me || body.read !== undefined || body.write !== undefined)) return no(403, 'owner-only');
        Object.assign(member, body);
        return { json: this.people(place, me) };
      }
      if (kind === 'people') {
        if (!isOwner && part !== me) return no(403, 'owner-only');
        place.members = place.members.filter(one => one.id !== part);
        return { json: { removed: true } };
      }
      if (!isOwner) return no(403, 'owner-only');
      if (method === 'DELETE') { this.invites = this.invites.filter(one => one.id !== part); return { json: { removed: true } }; }
      place.members[0]!.name = body.name;
      const invite: Invite = { id: `i_${this.invites.length + 1}`, code: `code-${this.invites.length + 1}`, place: place.id, from: body.name, read: body.read, write: body.write, createdAt: NOW, expiresAt: LATER };
      this.invites.push(invite);
      return { json: { id: invite.id, code: invite.code, expiresAt: LATER } };
    }

    if (path === '/api/goals/move') {
      const [from, to] = [body.from, body.to].map(id => mine.find(one => one.id === id));
      if (!from || !to) return no(404, 'no-workspace');
      if (from.members[0]!.id !== me) return no(403, 'owner-only');
      if (!to.members.find(({ id }) => id === me)!.write) return no(403, 'no-write');
      const moved = from.workspace.tabs.filter(({ id }) => body.goals.includes(id));
      this.change(from, { ...from.workspace, tabs: from.workspace.tabs.filter(({ id }) => !body.goals.includes(id)) });
      this.change(to, { ...to.workspace, tabs: [...to.workspace.tabs, ...moved.map(({ id, tree }) => ({ id, tree }))] });
      return { json: { moved: moved.map(({ id }) => id) } };
    }

    // From here on it is about the goals of one place.
    const place = header('goaal-workspace') ? mine.find(one => one.id === header('goaal-workspace')) : this.draftsOf(me);
    if (!place) return no(404, 'no-workspace');
    const { role, read, write } = place.members.find(({ id }) => id === me)!;
    const access = role === 'owner' ? 'owner' : [read && 'read', write && 'write'].filter(Boolean).join(' ');
    const refuse = (code: string) => ({ ...no(403, code), access });
    if (path === '/api/call') {
      if (!write) return refuse('no-write');
      this.calls.push({ place: place.id, ...body });
      if (body.name === 'add_task') return { json: body.input.parentId === 'gl_xnc' ? { result: { ok: true, shortId: 'gl_xnc34' } } : { error: 'There is no task with that ID.' }, access };
      return { json: { result: { ok: true, tabId: 'tab_new', shortId: 'gl_new' } }, access };
    }
    if (!read) return refuse('no-read');
    if (path === '/api/workspace') {
      if (method === 'PUT') {
        if (!write) return refuse('no-write');
        if (body.revision !== place.revision) return { status: 409, json: { revision: place.revision, workspace: place.workspace }, access };
        const sent = body.workspace as FakePlace['workspace'];
        const lost = role === 'owner' ? [] : place.workspace.tabs.filter(({ id }) => !sent.tabs.some(tab => tab.id === id));
        const lostFolders = role === 'owner' ? [] : (place.workspace.folders ?? []).filter(({ id }) => !sent.folders?.some(folder => folder.id === id));
        this.change(place, { tabs: [...sent.tabs, ...lost], ...(place.kind === 'workspace' ? { folders: [...sent.folders ?? [], ...lostFolders] } : {}) });
      }
      return { json: { revision: place.revision, workspace: place.workspace }, access };
    }
    if (path === '/api/shares') return role === 'owner' ? { json: { shares: [], notices: [], canShareChats: true }, access } : refuse('owner-only');
    if (path === '/api/chats') return { json: { revision: 1, threads: this.chats, onCall: [], maxMessageLength: 10_000 }, access };
    if (path === '/api/work') return { json: { work: [] }, access };
    return { status: 404, json: {}, access };
  }

  private async handle(route: Route): Promise<void> {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (this.down || this.downFor?.test(pathname)) return route.abort();
    const headers = { 'access-control-allow-origin': SITE, 'access-control-allow-headers': '*, Authorization, Content-Type, Goaal-Workspace', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'Goaal-Access' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    this.asked.push(`${request.method()} ${pathname} ${request.headers()['goaal-workspace'] ?? ''}`.trim());
    const { status = 200, json, access } = this.answer(request.method(), pathname, name => request.headers()[name] ?? '', request.postData() ? request.postDataJSON() : {});
    await route.fulfill({ status, json, headers: { ...headers, ...(access === undefined ? {} : { 'Goaal-Access': access }) } });
  }

  // The site of this build, with this server. `as`: who is signed in already.
  async open(context: BrowserContext, baseURL: string, { as = SAM as string | null } = {}): Promise<void> {
    await context.route(`${API}/**`, route => this.handle(route));
    await context.route(`${SIGN_IN}/**`, route => {
      const { pathname } = new URL(route.request().url());
      const headers = { 'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'Authorization, Content-Type' };
      if (pathname === '/v1/status') return route.fulfill({ headers, json: { data: { status: 'ok', email: true, google: null } } });
      if (pathname === '/v1/signin') return route.fulfill({ headers, json: { data: { accessToken: `token-${SAM}`, sessionId: 'ws_test', expiresIn: 90_000, user: { id: SAM, email: 'sam@example.com' } } } });
      if (pathname === '/v1/cli/grants') return route.fulfill({ headers, json: { data: { grants: this.computers } } });
      return route.fulfill({ headers, json: { data: {} } });
    });
    await context.route(`${SITE}/**`, async route => {
      const response = await fetch(route.request().url().replace(SITE, baseURL));
      let body = Buffer.from(await response.arrayBuffer());
      if (response.headers.get('content-type')?.includes('text/html')) {
        body = Buffer.from(body.toString().replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${API}">`)
          .replace('<meta name="goaal-sign-in" content="">', `<meta name="goaal-sign-in" content="${SIGN_IN}">`)
          .replace('connect-src', `connect-src ${API} ${SIGN_IN}`));
      }
      await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body });
    });
    if (!as) return;
    const session = { access: `token-${as}`, id: 'ws_test', until: Date.now() + 86_400_000, user: { id: as, email: 'sam@example.com', kinds: ['password'] }, workspace: this.draftsOf(as).id };
    await context.addInitScript(text => { if (location.origin === 'https://goaal.test' && !sessionStorage.getItem('test.started')) { if (!localStorage.getItem('goaal.session')) localStorage.setItem('goaal.session', text); sessionStorage.setItem('test.started', '1'); } }, JSON.stringify(session));
  }
}

export const at = (id = ''): string => `${SITE}/${id ? `?w=${id}` : ''}`;
export const tabs = (page: Page) => page.locator('#tabs-container [data-select-tab]');
export const tool = (page: Page, name: string, input: object = {}): Promise<unknown> => page.evaluate(([one, args]) => window.GoalOrganogramAgent.callTool(one as string, args), [name, input] as const);
// The overview of the place, like a file manager.
export const openOverview = (page: Page): Promise<void> => page.locator('#btn-places').click();
export const placeAction = async (page: Page, name: string): Promise<void> => {
  await page.locator('#btn-place-menu').click();
  await page.getByRole('menuitem', { name }).click();
};
// Every goal and folder text that this browser keeps, by the workspace in the name of its copy.
export const copies = (page: Page): Promise<Record<string, string>> => page.evaluate(() => Object.fromEntries(Object.entries({ ...localStorage }).filter(([key]) => key.includes('file_sync'))));
