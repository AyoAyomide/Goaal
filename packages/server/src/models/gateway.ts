// The only way to the goals on a server with sign-in. For every request it asks the control database who
// this is, which workspace they may use and in which role, and where that workspace is. Only then does it
// ask that shard. Nothing else may use a shard.
import RefusedError from '../errors/refusedError.ts';
import { hashToken, newAccessToken } from '../helpers/@accessToken.ts';
import { isForAgents } from '../routes/path.ts';
import { createMover } from './move.ts';
import { newId } from './sqlite/control-tables.ts';
import type { AskingApp, ConnectedApp, TokenPair } from './sqlite/app-tables.ts';
import type { Access, Account, ControlTables, Identity, Place, Who } from './sqlite/control-tables.ts';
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

export interface AppAccess { access: string; renew: string }
const hashPair = ({ access, renew }: AppAccess): TokenPair => ({ access: hashToken(access), renew: hashToken(renew) });

export interface Gateway {
  // Where someone's goals are. Someone new who signed in gets a workspace.
  find(who: Who, workspaceId?: string): Promise<{ access: Access; shardId: string }>;
  // Without a workspace ID: the person's own workspace. `who` must come from access/token.ts.
  answer(who: Who, request: Request, workspaceId?: string): Promise<Response>;
  upload(token: string, request: Request): Promise<Response>;
  // Opens a socket that tells a page about changes. `until`: when the sign-in ends.
  listen(who: Who, until?: number, workspaceId?: string): Promise<Response>;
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
  allowApp(who: Who, app: AskingApp, binding: string): Promise<{ code: string }>;
  endApps(who: Who, id?: string): Promise<void>;
  // The app itself asks for its access, and renews it. Null: that does not work, or not anymore.
  connectApp(code: string, binding: string): Promise<AppAccess | null>;
  renewApp(renew: string, clientHash: string): Promise<AppAccess | null>;

  // A guest: someone with goals and a token, but no sign-in. `address`: see access/address.ts.
  addGuest(address: string): Promise<{ token: string; expiresAt: number }>;
  // Someone who was a guest signed in. The goals become theirs, and the guest's token ends.
  keepGuest(identity: Identity, token: string): Promise<void>;
  // Deletes guests whose time is over, with their goals. True: there are more.
  removeGuests(): Promise<boolean>;
  // Deletes one guest now, because they asked for it.
  deleteGuest(who: Who): Promise<void>;

  // For whoever runs the server, and not for a route. People can't use the workspace while it moves.
  moveWorkspace(workspaceId: string, toShardId: string): Promise<void>;
  // Goes on with moves that stopped halfway.
  finishMoves(startedBefore?: number): Promise<void>;
}

const GUESTS_AT_ONCE = 100;

const REFUSED: Record<Exclude<Place['no'], undefined>, [status: number, message: string]> = {
  new: [404, 'Workspace not found.'],
  // The same answer whether it does not exist or belongs to someone else.
  'not-found': [404, 'Workspace not found.'],
  ended: [401, 'This access has ended. Goals without a sign-in are deleted when nobody uses them for some days.'],
  gone: [403, 'This account or workspace is closed.'],
  moving: [503, 'Your goals are being moved. Try again soon.'],
};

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
    const { access, shardId } = await findPerson(who);
    await control().setAgents(who, tokenHash);
    await disconnectAgents(access.workspaceId, shardId);
  }

  // Only for Members, and the old key does not work anymore. So a shard that does not answer is no reason to fail: whoever
  // made a new key would never see it.
  async function disconnectAgents(workspaceId: string, shardId: string): Promise<void> {
    try { await shard(shardId).disconnectAgents(workspaceId); }
    catch (error) { console.error(`Could not disconnect the agents of workspace ${workspaceId}: ${(error as Error).name}`); }
  }

  // The person themself, and not an agent with a token of their own.
  async function findPerson(who: Who, workspaceId?: string) {
    const place = await find(who, workspaceId);
    if (place.access.agent) throw new RefusedError(403, 'This key is only for AI agents and the goaal command.');
    return place;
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
    async answer(who, request, workspaceId) {
      const { access, shardId } = await (isForAgents(new URL(request.url).pathname) ? find : findPerson)(who, workspaceId);
      const passed = new Request(request);
      passed.headers.set('goaal-shard', shardId);
      return shard(shardId).answer(access, passed);
    },
    async upload(token, request) {
      const shardId = shardIn(token);
      if (!shardId) throw new RefusedError(404, 'This upload link has expired or was already used.');
      return shard(shardId).upload(token, request);
    },
    async listen(who, until, workspaceId) {
      const { access, shardId } = await findPerson(who, workspaceId);
      return databases.listen(shardId, access, until);
    },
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
    async allowApp(who, app, binding) {
      const { access } = await findPerson(who);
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
    async addGuest(address) {
      const no = await control().countGuest(address);
      if (no === 'off') throw new RefusedError(401, 'Sign in first.');
      if (no) throw new RefusedError(429, 'Too many people started here without a sign-in today. Sign in, or try again tomorrow.');
      const { workspaceId, shardId } = await addWorkspace();
      const token = newAccessToken();
      return { token, expiresAt: await control().addGuest(hashToken(token), workspaceId, shardId) };
    },
    async keepGuest(identity, token) {
      const tokenHash = hashToken(token);
      const [guest, account] = [await control().find({ tokenHash }), await control().find(identity)];
      // Another request, such as from a second tab, did this in between: these goals are theirs already.
      if (guest.no === undefined && account.no === undefined && guest.access.workspaceId === account.access.workspaceId) return;
      // Someone who opens Goaal and then signs in to an account should not get an empty workspace each time.
      const isEmpty = guest.no === undefined && account.no !== 'new' && account.no !== 'gone' && await shard(guest.shardId).dropUnused(guest.access.workspaceId);
      // Or sees an empty page, because they signed in somewhere before and saved nothing: then these goals come first.
      const own = guest.no !== 'ended' && account.no === undefined && !isEmpty && !await shard(account.shardId).hasGoals(account.access.workspaceId) ? account : null;
      const no = await control().keepGuest(identity, tokenHash, isEmpty, own !== null);
      if (no === 'full') throw new RefusedError(413, 'This account has too many workspaces to add these goals. They are still here as long as you do not sign in.');
      if (no) throw new RefusedError(...REFUSED[no]);
      // The key that the guest made for agents ended too.
      if (guest.no === undefined && !isEmpty) {
        await disconnectAgents(guest.access.workspaceId, guest.shardId);
        await shard(guest.shardId).closeTabs(guest.access.workspaceId);
      }
      // Only now, so that the person always has a workspace, also when this stops halfway.
      if (own && await shard(own.shardId).dropUnused(own.access.workspaceId)) await control().removeUnused(own.access.workspaceId);
    },
    async removeGuests() {
      const old = await control().closeGuests(GUESTS_AT_ONCE);
      const removed = await clear(old);
      // When all of them fail, the next day is soon enough.
      return old.length === GUESTS_AT_ONCE && removed > 0;
    },
    async deleteGuest(who) {
      const closed = 'tokenHash' in who ? await control().closeGuest(who.tokenHash) : 'user';
      if (closed === 'user') throw new RefusedError(403, 'Only the goals of a guest can be deleted here.');
      if (closed === 'ended') throw new RefusedError(...REFUSED.ended);
      // Nobody can open them anymore. What can't be removed now goes with the old guests, within a day.
      await clear(closed);
    },
    ...createMover(databases),
  };
}
