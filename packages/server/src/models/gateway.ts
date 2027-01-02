// The only way to the goals on a server with sign-in. For every request it asks the control database who
// this is, which workspace they may use and in which role, and where that workspace is. Only then does it
// ask that shard. Nothing else may use a shard.
import { randomBytes } from 'node:crypto';
import RefusedError from '../errors/refusedError.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { noWrite, ownerOnly } from '../tools/rights.ts';
import { hashToken, newAccessToken } from '../helpers/@accessToken.ts';
import { isForAgents } from '../routes/path.ts';
import { moveGoals } from './goal-move.ts';
import { createMover } from './move.ts';
import { rightsOf } from './shard.ts';
import { newId } from './sqlite/control-tables.ts';
import { personName, workspaceNameOf } from './sqlite/people-tables.ts';
import type { May, No, People, WorkspaceRow } from './sqlite/people-tables.ts';
import type { AskingApp, ConnectedApp, TokenPair } from './sqlite/app-tables.ts';
import type { ConnectionAccess } from './sqlite/connection-tables.ts';
import type { Access, Account, ControlTables, Identity, KeepGuest, Place, Who } from './sqlite/control-tables.ts';
import type { SocketTicket } from './sqlite/socket-tables.ts';
import type { Shard, ToolAnswer } from './shard.ts';

// On Cloudflare each database is somewhere else, so every answer may take a moment.
type Remote<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => R | Promise<Awaited<R>> : never };

// Asked for each time: on Cloudflare, a connection made for one request can't be used in another.
export interface Databases {
  control(): Remote<ControlTables>;
  shard(shardId: string): Remote<Omit<Shard, 'cleanUp' | 'storeHistory' | 'listen'>>;
  // Apart: on Cloudflare a socket can't be the answer of a method.
  listen(shardId: string, access: Access, until?: number): Response | Promise<Response>;
  // Whether this shard is there. For names that came from outside: a database must not be made for one.
  hasShard?(shardId: string): boolean;
}

export type ShardOf = Databases['shard'];
export interface FoundPlace { access: Access; shardId: string }

// What a web page or the goaal command shows. `goals`: null when this person may not look, or when it does not answer now.
export interface WorkspaceView extends Omit<WorkspaceRow, 'me' | 'shardId' | 'isMoving'> { goals: number | null }
// Tells what someone may do, with every answer about goals.
export const ACCESS_HEADER = 'Goaal-Access';

export interface AppAccess { access: string; renew: string }
const hashPair = ({ access, renew }: AppAccess): TokenPair => ({ access: hashToken(access), renew: hashToken(renew) });

export interface Gateway {
  // Where someone's goals are. Someone new who signed in gets a workspace.
  find(who: Who, workspaceId?: string): Promise<FoundPlace>;
  // Without a workspace ID: the person's own workspace. `who` must come from access/token.ts.
  // `maxBytes`: the largest body.
  answer(who: Who, request: Request, workspaceId?: string, maxBytes?: number): Promise<Response>;
  upload(token: string, request: Request, maxBytes?: number): Promise<Response>;
  // Opens a socket that tells a page or the goaal command about changes. `until`: when the sign-in ends.
  listen(who: Who, until?: number, workspaceId?: string): Promise<Response>;
  // A page can't send its sign-in with a socket, so it asks for a ticket first: see sqlite/socket-tables.ts.
  addTicket(ticket: SocketTicket): Promise<{ ticket: string }>;
  useTicket(ticket: string): Promise<SocketTicket | null>;
  // What the relay says: see Shard.
  sharesChanged(goals: string[], members: string[]): Promise<void>;
  callTool(who: Who, name: string, args?: Record<string, unknown>, workspaceId?: string): Promise<ToolAnswer>;

  account(who: Who): Promise<Account>;
  // The access that AI agents have to someone's goals: since when, a new one instead of it, and none anymore.
  agentsSince(who: Who): Promise<number | null>;
  addAgents(who: Who): Promise<{ token: string }>;
  endAgents(who: Who): Promise<void>;
  // The apps that someone connected. The person allows one, and gets a code for it. `binding`: what the app must know
  // to use that code.
  apps(who: Who): Promise<ConnectedApp[]>;
  allowApp(who: Who, app: AskingApp, binding: string, workspaceId?: string): Promise<{ code: string }>;
  endApps(who: Who, id?: string): Promise<void>;
  // The app itself asks for its access, and renews it. Null: that does not work, or not anymore.
  connectApp(code: string, binding: string): Promise<AppAccess | null>;
  renewApp(renew: string, clientHash: string): Promise<AppAccess | null>;

  // Workspaces that people make: see sqlite/people-tables.ts. An agent or an app may only ask for the list. The goaal command
  // may also make, rename and delete them, and move goals. Everything about people is only for the person themself.
  workspaces(who: Who): Promise<WorkspaceView[]>;
  makeWorkspace(who: Who, name: unknown): Promise<WorkspaceView>;
  renameWorkspace(who: Who, workspaceId: string, name: unknown): Promise<WorkspaceView>;
  // `name`: its name, typed again.
  deleteWorkspace(who: Who, workspaceId: string, name: unknown): Promise<void>;
  people(who: Who, workspaceId: string): Promise<People>;
  setPerson(who: Who, workspaceId: string, personId: string, change: { read?: unknown; write?: unknown; name?: unknown }): Promise<People>;
  removePerson(who: Who, workspaceId: string, personId: string): Promise<void>;
  invite(who: Who, workspaceId: string, invite: { read?: unknown; write?: unknown; name?: unknown }): Promise<{ id: string; code: string; expiresAt: number }>;
  endInvite(who: Who, workspaceId: string, inviteId: string): Promise<void>;
  lookAtInvite(who: Who, code: unknown): Promise<May & { workspace: string; kind: WorkspaceRow['kind']; from: string; expiresAt: number }>;
  acceptInvite(who: Who, code: unknown, name: unknown): Promise<WorkspaceView>;
  moveGoals(who: Who, move: { from?: unknown; to?: unknown; goals?: unknown; folderId?: unknown }): Promise<string[]>;
  // What someone lets their own computers, apps and agents do in one workspace: see sqlite/connection-tables.ts. The list has only
  // those that may do less than the person. Only for the person themself, also a guest.
  connections(who: Who, workspaceId: string): Promise<ConnectionAccess[]>;
  setConnection(who: Who, workspaceId: string, connectionId: string, may: { read?: unknown; write?: unknown }): Promise<ConnectionAccess[]>;

  // A guest: someone with goals and a token, but no sign-in. `address`: see access/address.ts.
  addGuest(address: string): Promise<{ token: string; expiresAt: number }>;
  // Someone who was a guest signed in. The goals become theirs, and the guest's token ends.
  keepGuest(identity: Identity, token: string): Promise<void>;
  // Deletes guests whose time is over, with their goals. True: there are more.
  removeGuests(): Promise<boolean>;
  // Deletes someone now, because they asked for it: a guest, or a person who signed in.
  deleteAccount(who: Who): Promise<void>;

  // For whoever runs the server, and not for a route. People can't use the workspace while it moves.
  moveWorkspace(workspaceId: string, toShardId: string): Promise<void>;
  // Goes on with moves that stopped halfway.
  finishMoves(startedBefore?: number): Promise<void>;
}

const GUESTS_AT_ONCE = 100;

const REFUSED: Record<Exclude<Place['no'], undefined>, [status: number, message: string, code?: string]> = {
  new: [404, 'Workspace not found.', 'no-workspace'],
  // The same answer whether it does not exist or belongs to someone else.
  'not-found': [404, 'Workspace not found.', 'no-workspace'],
  ended: [401, 'This access has ended. Goals without a sign-in are deleted when nobody uses them for some days.'],
  gone: [403, 'This account or workspace is closed.'],
  moving: [503, 'Your goals are being moved. Try again soon.'],
};

const NO: Record<Exclude<No, 'not-found' | 'moving'> | 'ended', [status: number, message: string, code: string]> = {
  'owner-only': [403, 'Only the owner can do this.', 'owner-only'],
  drafts: [403, 'Drafts can not be renamed or deleted. Everything starts there.', 'drafts'],
  connections: [413, 'Too many computers and apps have limits here.', 'connections'],
  full: [413, 'You have too many workspaces. Delete one first.', 'full'],
  name: [409, 'This is not the name of the workspace. Type it exactly.', 'name'],
  invite: [404, 'This invite does not work (anymore). Ask for a new one.', 'invite'],
  already: [409, 'You are in there already.', 'already'],
  access: [400, 'Someone needs to read, to write, or both. Remove them instead.', 'access'],
  'too-many': [413, 'There are too many people here. Open invites count too.', 'too-many'],
  ended: [403, 'Sign in to make workspaces and to invite people.', 'sign-in'],
};
const refuse = (no: No | 'ended'): RefusedError => new RefusedError(...(no === 'not-found' || no === 'moving' ? REFUSED[no] : NO[no]));
const isNo = (answer: unknown): answer is No | 'ended' => typeof answer === 'string';

function mayOf({ read, write }: { read?: unknown; write?: unknown }): May {
  if (typeof read !== 'boolean' || typeof write !== 'boolean') throw new RefusedError(400, 'Send read and write as true or false.');
  if (!read && !write) throw refuse('access');
  return { read, write };
}
function nameOf(value: unknown): string {
  const name = personName(value);
  if (!name) throw new RefusedError(400, 'Type your name, so that the others know who you are.', 'name');
  return name;
}
function newWorkspaceName(value: unknown): string {
  const name = workspaceNameOf(value);
  if (!name) throw new RefusedError(400, 'Give the workspace a name.', 'name');
  return name;
}

export function accessText(access: Access): string {
  const { owner, read, write } = rightsOf(access);
  return owner ? 'owner' : [read && 'read', write && 'write'].filter(Boolean).join(' ');
}

export function createGateway(databases: Databases): Gateway {
  const { control, shard } = databases;
  // The shard in a code that came from outside.
  const shardIn = (code: string): string | null => {
    const shardId = /^(shard_\d{1,4})\./.exec(code)?.[1];
    return shardId && (databases.hasShard?.(shardId) ?? true) ? shardId : null;
  };

  // The workspace is in its shard before the control database names it. So a shard never has to guess
  // whether a workspace it does not know is new, or has moved away.
  async function addWorkspace(): Promise<{ workspaceId: string; shardId: string }> {
    const [workspaceId, shardId] = [newId('w'), await control().shardForNew()];
    await shard(shardId).addWorkspace(workspaceId);
    return { workspaceId, shardId };
  }

  async function addPerson(identity: Identity): Promise<void> {
    const { workspaceId, shardId } = await addWorkspace();
    if (!await control().add(identity, workspaceId, shardId)) await shard(shardId).dropUnused(workspaceId);
  }

  async function find(who: Who, workspaceId?: string) {
    let place = await control().find(who, workspaceId);
    if (place.no === 'new' && workspaceId === undefined && !('tokenHash' in who)) {
      await addPerson(who);
      place = await control().find(who);
    }
    if (place.no !== undefined) throw new RefusedError(...REFUSED[place.no]);
    return place;
  }

  // A new key, or none anymore. Whoever had the old one is not connected now.
  async function setAgents(who: Who, tokenHash: string | null): Promise<void> {
    await findPerson(who);
    await control().setAgents(who, tokenHash);
    // The key works for every workspace that they are in.
    const rows = await control().workspaces(who);
    await Promise.all(rows.map(({ id, shardId, role, me }) => disconnectAgents(id, shardId, role === 'owner' ? undefined : me)));
  }

  // Only for Members, and the old key does not work anymore. So a shard that does not answer is no reason to fail: whoever
  // made a new key would never see it.
  async function disconnectAgents(workspaceId: string, shardId: string, personId?: string): Promise<void> {
    try { await shard(shardId).disconnectAgents(workspaceId, personId); }
    catch (error) { console.error(`Could not disconnect the agents of workspace ${workspaceId}: ${(error as Error).name}`); }
  }

  // Who may use this workspace, or what they may do, changed. Whoever still may look connects again. The change itself is done,
  // so a shard that does not answer must not make it fail. Each socket ends by itself too: see GOAAL_SOCKET_HOURS.
  async function closeTabs(workspaceId: string, shardId: string): Promise<void> {
    try { await shard(shardId).closeTabs(workspaceId); }
    catch (error) { console.error(`Could not close the open pages of workspace ${workspaceId}: ${(error as Error).name}`); }
  }
  // Before the change, because someone who leaves can't find it anymore.
  async function shardOf(who: Who, workspaceId: string): Promise<string | undefined> {
    const place = await control().find(who, workspaceId);
    return place.no === undefined ? place.shardId : undefined;
  }

  const forAgents = () => new RefusedError(403, 'This key is only for AI agents and the goaal command.');
  // Or it could make access that stays after the person removed the command.
  const isCommand = (who: Who): boolean => 'isCommand' in who && who.isCommand === true;

  // The person themself, and not their command or an agent with a token of their own.
  async function findPerson(who: Who, workspaceId?: string) {
    if (isCommand(who)) throw forAgents();
    const place = await find(who, workspaceId);
    if (place.access.agent) throw forAgents();
    return place;
  }

  // The person, or their goaal command. Not an agent or an app.
  async function findUser(who: Who): Promise<FoundPlace> {
    const place = await find(who);
    if (place.access.agent || place.access.guest) throw refuse('ended');
    return place;
  }

  // For what the goaal command does with a whole workspace. The person can have given this computer less.
  async function checkComputer(who: Who, workspaceId: string, what: string): Promise<void> {
    if (!isCommand(who)) return;
    const rights = rightsOf((await find(who, workspaceId)).access);
    if (rights.limited) throw ownerOnly(what, rights);
  }

  async function viewOf({ me: _, shardId, isMoving, ...row }: WorkspaceRow): Promise<WorkspaceView> {
    if (!row.read || isMoving) return { ...row, goals: null };
    try { return { ...row, goals: await shard(shardId).countGoals(row.id, false) }; } catch (error) {
      console.error(`Could not count the goals of workspace ${row.id}: ${(error as Error).name}`);
      return { ...row, goals: null };
    }
  }
  async function viewOne(who: Who, workspaceId: string): Promise<WorkspaceView> {
    const row = (await control().workspaces(who)).find(({ id }) => id === workspaceId);
    if (!row) throw refuse('not-found');
    return viewOf(row);
  }
  async function peopleOf(who: Who, workspaceId: string): Promise<People> {
    const people = await control().people(who, workspaceId);
    if (isNo(people)) throw refuse(people);
    return people;
  }

  // Moves everything that a guest has to the drafts of the account that they sign in to. Not everything can: then the goals
  // that are left become a workspace.
  async function mergeGuest(guest: FoundPlace, account: FoundPlace, hasApps: boolean): Promise<KeepGuest> {
    const from = guest.access.workspaceId;
    const apart = async (): Promise<KeepGuest> => await shard(account.shardId).countGoals(account.access.workspaceId) ? 'beside' : 'first';
    // The others must not suddenly see what the guest made.
    if (await control().isShared(account.access.workspaceId)) return 'beside';
    // The guest let an app use these goals only. It must not get those of the account.
    if (hasApps) return apart();
    for (let tries = 0; tries < 3; tries++) {
      const { ids, shared } = await shard(guest.shardId).goalList(from);
      if (shared) return apart();
      try { await moveGoals(shard, guest, account, ids); } catch (error) {
        // Too many or too large for one place, or there is one with the same ID.
        if (error instanceof RefusedError && (error.status === 413 || error.code === 'taken' || error.code === 'shared')) return 'beside';
        throw error;
      }
      // Unless something was saved in the meantime, such as in a second tab.
      if (await shard(guest.shardId).closeEmpty(from)) return 'merged';
    }
    throw new RefusedError(409, 'Your goals change all the time now. Close Goaal in other tabs, and try again.', 'changed');
  }

  // The number that are gone. One that fails is tried again later, and must not stop the others.
  async function clear(closed: { workspaceId: string; shardId: string }[]): Promise<number> {
    let removed = 0;
    for (const { workspaceId, shardId } of closed) {
      try {
        await shard(shardId).deleteWorkspace(workspaceId);
        await control().removeWorkspace(workspaceId);
        removed++;
      } catch (error) { console.error(`Could not delete workspace ${workspaceId}: ${(error as Error).name}`); }
    }
    return removed;
  }

  return {
    find,
    async answer(who, request, workspaceId, maxBytes = Infinity) {
      const look = () => (isForAgents(new URL(request.url).pathname) ? find : findPerson)(who, workspaceId);
      let place = await look();
      const { method, headers } = request;
      let body: Uint8Array<ArrayBuffer> | null = null;
      if (request.body) {
        body = await readBytes(request, maxBytes);
        if (!body) throw new RefusedError(413, `This is larger than ${maxBytes / 1024 / 1024} MB.`);
        // Someone can send it slowly, and what they may do can change in the meantime.
        place = await look();
      }
      const { access, shardId } = place;
      const passed = new Request(request.url, { method, headers, body });
      passed.headers.set('goaal-shard', shardId);
      const response = await shard(shardId).answer(access, passed, who);
      // The headers of an answer from another database can't be changed.
      const answer = new Response(response.body, response);
      answer.headers.set(ACCESS_HEADER, accessText(access));
      return answer;
    },
    async upload(token, request, maxBytes = Infinity) {
      const shardId = shardIn(token);
      const ended = new RefusedError(404, 'This upload link has expired or was already used.');
      if (!shardId) throw ended;
      const asked = await shard(shardId).askedBy(token);
      if (!asked?.who) throw ended;
      // Asked again, also after the file came: the owner can have changed what they may do.
      await find(asked.who, asked.workspaceId);
      const body = await readBytes(request, maxBytes);
      if (!body) throw new RefusedError(413, `File is too large (${maxBytes / 1024 / 1024} MB maximum).`);
      const place = await find(asked.who, asked.workspaceId);
      if (place.shardId !== shardId) throw ended;
      const { url, method, headers } = request;
      return shard(shardId).upload(token, new Request(url, { method, headers, ...(method === 'PUT' ? { body } : {}) }), place.access);
    },
    async listen(who, until, workspaceId) {
      // Also for `goaal wait` of someone who signed in. The shard refuses whoever may not look.
      const { access, shardId } = await find(who, workspaceId);
      if (access.agent) throw forAgents();
      return databases.listen(shardId, access, until);
    },
    async addTicket(asked) {
      // The same questions as when the socket opens, so that only someone with goals here can store anything.
      const { access } = await find(asked.who, asked.workspaceId);
      if (access.agent) throw forAgents();
      const ticket = randomBytes(32).toString('base64url');
      await control().addTicket(hashToken(ticket), { ...asked, workspaceId: access.workspaceId });
      return { ticket };
    },
    useTicket: async ticket => control().useTicket(hashToken(ticket)),
    async sharesChanged(goals, members) {
      const known = new Map<string, string | null>();
      const byShard = new Map<string, { goals: string[]; members: string[] }>();
      for (const [kind, codes] of [['goals', goals], ['members', members]] as const) for (const code of new Set(codes)) {
        const name = code.split('.', 1)[0]!;
        if (!known.has(name)) known.set(name, shardIn(code));
        const shardId = known.get(name);
        if (!shardId) continue;
        if (!byShard.has(shardId)) byShard.set(shardId, { goals: [], members: [] });
        byShard.get(shardId)![kind].push(code);
      }
      await Promise.all([...byShard].map(([shardId, codes]) => shard(shardId).sharesChanged(codes.goals, codes.members)));
    },
    async callTool(who, name, args, workspaceId) {
      const { access, shardId } = await find(who, workspaceId);
      return shard(shardId).callTool(access, name, args);
    },
    async account(who) {
      await findPerson(who);
      return control().account(who);
    },
    async agentsSince(who) {
      await findPerson(who);
      return control().agentsSince(who);
    },
    async addAgents(who) {
      const token = newAccessToken();
      await setAgents(who, hashToken(token));
      return { token };
    },
    endAgents: who => setAgents(who, null),
    async apps(who) {
      await findPerson(who);
      return control().apps(who);
    },
    async allowApp(who, app, binding, workspaceId) {
      const { access } = await findPerson(who, workspaceId);
      const code = newAccessToken();
      const no = await control().addCode(who, access.workspaceId, hashToken(code + binding), app);
      if (no === 'full') throw new RefusedError(413, 'You connected too many apps. Remove one first, in Goaal under More > Settings > MCP / CLI.');
      if (no) throw new RefusedError(...REFUSED[no]);
      return { code };
    },
    async endApps(who, id) {
      await findPerson(who);
      await control().endApps(who, id);
    },
    async connectApp(code, binding) {
      const pair = { access: newAccessToken(), renew: newAccessToken() };
      return await control().useCode(hashToken(code + binding), hashPair(pair)) ? pair : null;
    },
    async renewApp(renew, clientHash) {
      const pair = { access: newAccessToken(), renew: newAccessToken() };
      return await control().renewApp(hashToken(renew), clientHash, hashPair(pair)) ? pair : null;
    },
    async workspaces(who) {
      const place = await control().find(who);
      if (place.no === 'new' && !('tokenHash' in who)) await addPerson(who);
      // Drafts that are being moved are no reason to hide the others.
      else if (place.no !== undefined && place.no !== 'moving') throw new RefusedError(...REFUSED[place.no]);
      return Promise.all((await control().workspaces(who)).map(viewOf));
    },
    async makeWorkspace(who, value) {
      const name = newWorkspaceName(value);
      await findUser(who);
      const { workspaceId, shardId } = await addWorkspace();
      const no = await control().makeWorkspace(who, workspaceId, shardId, name);
      if (no) {
        await shard(shardId).dropUnused(workspaceId);
        throw refuse(no);
      }
      return { id: workspaceId, name, kind: 'workspace', role: 'owner', read: true, write: true, people: 1, goals: 0 };
    },
    async renameWorkspace(who, workspaceId, value) {
      const name = newWorkspaceName(value);
      await findUser(who);
      await checkComputer(who, workspaceId, 'rename a workspace');
      const no = await control().renameWorkspace(who, workspaceId, name);
      if (no) throw refuse(no);
      return viewOne(who, workspaceId);
    },
    async deleteWorkspace(who, workspaceId, name) {
      await findUser(who);
      await checkComputer(who, workspaceId, 'delete a workspace');
      const closed = await control().closeWorkspace(who, workspaceId, typeof name === 'string' ? name : '');
      if (isNo(closed)) throw refuse(closed);
      // Nobody can open it anymore. What can't be removed now goes with the old guests, within a day.
      await clear([{ workspaceId, shardId: closed.shardId }]);
    },
    async people(who, workspaceId) {
      await findPerson(who);
      return peopleOf(who, workspaceId);
    },
    async setPerson(who, workspaceId, personId, { read, write, name }) {
      await findPerson(who);
      for (const value of [read, write]) if (value !== undefined && typeof value !== 'boolean') throw new RefusedError(400, 'Send read and write as true or false.');
      const change = { ...(read === undefined ? {} : { read: read as boolean }), ...(write === undefined ? {} : { write: write as boolean }), ...(name === undefined ? {} : { name: nameOf(name) }) };
      const shardId = await shardOf(who, workspaceId);
      const no = await control().setPerson(who, workspaceId, personId, change);
      if (no) throw refuse(no);
      if (shardId && (read !== undefined || write !== undefined)) await closeTabs(workspaceId, shardId);
      return peopleOf(who, workspaceId);
    },
    async removePerson(who, workspaceId, personId) {
      await findPerson(who);
      const shardId = await shardOf(who, workspaceId);
      const no = await control().removePerson(who, workspaceId, personId);
      if (no) throw refuse(no);
      if (shardId) await closeTabs(workspaceId, shardId);
    },
    async invite(who, workspaceId, { name, ...may }) {
      const [access, from] = [mayOf(may), nameOf(name)];
      await findPerson(who);
      const code = newAccessToken();
      const invite = await control().invite(who, workspaceId, hashToken(code), access, from);
      if (isNo(invite)) throw refuse(invite);
      return { ...invite, code };
    },
    async endInvite(who, workspaceId, inviteId) {
      await findPerson(who);
      const no = await control().endInvite(who, workspaceId, inviteId);
      if (no) throw refuse(no);
    },
    async lookAtInvite(who, code) {
      await findPerson(who);
      const invite = typeof code === 'string' ? await control().look(hashToken(code)) : 'invite';
      if (isNo(invite)) throw refuse(invite);
      return invite;
    },
    async acceptInvite(who, code, value) {
      await findPerson(who);
      const name = nameOf(value);
      const joined = typeof code === 'string' ? await control().accept(who, hashToken(code), name) : 'invite';
      if (isNo(joined)) throw refuse(joined);
      return viewOne(who, joined.workspaceId);
    },
    async moveGoals(who, { from, to, goals, folderId }) {
      const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
      if (!isText(from) || !isText(to) || !Array.isArray(goals) || !goals.length || !goals.every(isText) || (folderId !== undefined && folderId !== null && !isText(folderId))) {
        throw new RefusedError(400, 'Send { "from", "to": IDs of workspaces, "goals": [IDs], "folderId"?: a folder in "to" }.');
      }
      if (from === to) throw new RefusedError(400, 'These goals are in this workspace already.');
      const user = await findUser(who);
      const [source, target] = await Promise.all([from, to].map(id => id === user.access.workspaceId ? user : find(who, id))) as [FoundPlace, FoundPlace];
      const [leaving, arriving] = [rightsOf(source.access), rightsOf(target.access)];
      if (!leaving.owner) throw ownerOnly('move goals to another place', leaving);
      if (!arriving.write) throw noWrite(arriving);
      return moveGoals(shard, source, target, goals, folderId ?? undefined);
    },
    async connections(who, workspaceId) {
      await findPerson(who, workspaceId);
      return control().connections(who, workspaceId);
    },
    async setConnection(who, workspaceId, connectionId, may) {
      const access = mayOf(may);
      const { shardId } = await findPerson(who, workspaceId);
      const no = await control().setConnection(who, workspaceId, connectionId, access);
      if (no) throw refuse(no);
      await closeTabs(workspaceId, shardId);
      return control().connections(who, workspaceId);
    },
    async addGuest(address) {
      const no = await control().countGuest(address);
      if (no === 'off') throw new RefusedError(401, 'Sign in first.');
      if (no) throw new RefusedError(429, 'Too many people started here without a sign-in today. Sign in, or try again tomorrow.');
      const { workspaceId, shardId } = await addWorkspace();
      const token = newAccessToken();
      return { token, expiresAt: await control().addGuest(hashToken(token), workspaceId, shardId) };
    },
    async keepGuest(identity, token) {
      if (isCommand(identity)) throw forAgents();
      const tokenHash = hashToken(token);
      const [guest, account] = [await control().find({ tokenHash }), await control().find(identity)];
      // Another request, such as from a second tab, did this in between: these goals are theirs already.
      if (guest.no === undefined && account.no === undefined && guest.access.workspaceId === account.access.workspaceId) return;
      if (guest.no === 'moving' || account.no === 'moving' || account.no === 'gone') throw new RefusedError(...REFUSED[account.no === 'gone' ? 'gone' : 'moving']);
      // The key of an agent, an app or another person must not give anyone their goals.
      if (guest.no === undefined && (!guest.access.guest || guest.access.agent || guest.access.app)) throw new RefusedError(...REFUSED.ended);
      let how: KeepGuest = 'empty';
      let isClosed = false;
      let isUnused = false;
      let hadGoals = 0;
      if (guest.no === undefined) {
        const from = guest.access.workspaceId;
        // Someone new becomes this guest, and keeps everything.
        if (account.no !== undefined) how = 'beside';
        else {
          // An app that the guest connected keeps its access. Without one, an empty place or only the sample goal goes with the
          // guest, within a day.
          const hasApps = (await control().apps({ tokenHash })).length > 0;
          isUnused = !hasApps && await shard(guest.shardId).dropUnused(from);
          isClosed = !hasApps && !isUnused && await shard(guest.shardId).closeSample(from);
          if (!isUnused && !isClosed) {
            hadGoals = await shard(guest.shardId).countGoals(from);
            how = await mergeGuest(guest, account, hasApps);
          }
          if (how === 'merged') isClosed = true;
        }
      }
      let no: Awaited<ReturnType<ReturnType<typeof control>['keepGuest']>> | 'failed' = 'failed';
      try {
        no = await control().keepGuest(identity, tokenHash, how);
        if (no === 'beside') no = await control().keepGuest(identity, tokenHash, how = 'beside');
      } finally {
        // The guest stays, so they need their workspace.
        if (no && isClosed && guest.no === undefined) await shard(guest.shardId).reopenSample(guest.access.workspaceId);
        if (no === 'failed' && isUnused && guest.no === undefined) {
          // Two tabs can both bring it back.
          try { await shard(guest.shardId).addWorkspace(guest.access.workspaceId); } catch { /* It is there. */ }
        }
      }
      if (no === 'full') {
        const isSplit = guest.no === undefined && await shard(guest.shardId).countGoals(guest.access.workspaceId) < hadGoals;
        throw new RefusedError(413, isSplit ? 'This account is full. Some of your goals are in it now. The others are still here as long as you do not sign in.'
          : 'This account has too many workspaces to add these goals. They are still here as long as you do not sign in.');
      }
      if (no) throw new RefusedError(...REFUSED[no === 'beside' ? 'moving' : no]);
      if (guest.no !== undefined || how === 'empty' || how === 'merged') return;
      // The key that the guest made for agents ended too.
      await disconnectAgents(guest.access.workspaceId, guest.shardId);
      await closeTabs(guest.access.workspaceId, guest.shardId);
      // Only now, so that the person always has a workspace, also when this stops halfway.
      if (how === 'first' && account.no === undefined && await shard(account.shardId).dropUnused(account.access.workspaceId)) await control().removeUnused(account.access.workspaceId);
    },
    async removeGuests() {
      const old = await control().closeGuests(GUESTS_AT_ONCE);
      const removed = await clear(old);
      // When all of them fail, the next day is soon enough.
      return old.length === GUESTS_AT_ONCE && removed > 0;
    },
    async deleteAccount(who) {
      if (isCommand(who)) throw forAgents();
      // Of other people. Their own ones are deleted, which closes them too.
      const joined = (await control().workspaces(who)).filter(({ role }) => role !== 'owner');
      const closed = 'tokenHash' in who ? await control().closeGuest(who.tokenHash) : await control().closeUser(who);
      if (closed === 'user') throw new RefusedError(403, 'Sign in to delete this account.');
      if (closed === 'ended') throw new RefusedError(...REFUSED.ended);
      // Nobody can open them anymore. What can't be removed now goes with the old guests, within a day.
      await clear(closed);
      await Promise.all(joined.map(({ id, shardId }) => closeTabs(id, shardId)));
    },
    ...createMover(databases),
  };
}
