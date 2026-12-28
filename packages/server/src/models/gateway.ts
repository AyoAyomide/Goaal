// The only way to the goals on a server with sign-in. For every request it asks the control database who
// this is, which workspace they may use and in which role, and where that workspace is. Only then does it
// ask that shard. Nothing else may use a shard.
import RefusedError from '../errors/refusedError.ts';
import { createMover } from './move.ts';
import { newId } from './sqlite/control-tables.ts';
import type { Access, ControlTables, Identity, Place } from './sqlite/control-tables.ts';
import type { Shard, ToolAnswer } from './shard.ts';

// On Cloudflare each database is somewhere else, so every answer may take a moment.
type Remote<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => R | Promise<Awaited<R>> : never };

// Asked for each time: on Cloudflare, a connection made for one request can't be used in another.
export interface Databases {
  control(): Remote<ControlTables>;
  shard(shardId: string): Remote<Omit<Shard, 'cleanUp'>>;
}

export interface Gateway {
  // Where someone's goals are. Someone new gets a workspace.
  find(identity: Identity, workspaceId?: string): Promise<{ access: Access; shardId: string }>;
  // Without a workspace ID: the person's own workspace. The identity must come from access/token.ts.
  answer(identity: Identity, request: Request, workspaceId?: string): Promise<Response>;
  callTool(identity: Identity, name: string, args?: Record<string, unknown>, workspaceId?: string): Promise<ToolAnswer>;

  // For whoever runs the server, and not for a route. People can't use the workspace while it moves.
  moveWorkspace(workspaceId: string, toShardId: string): Promise<void>;
  // Goes on with moves that stopped halfway.
  finishMoves(startedBefore?: number): Promise<void>;
}

const REFUSED: Record<Exclude<Place['no'], undefined>, [status: number, message: string]> = {
  new: [404, 'Workspace not found.'],
  // The same answer whether it does not exist or belongs to someone else.
  'not-found': [404, 'Workspace not found.'],
  gone: [403, 'This account or workspace is closed.'],
  moving: [503, 'Your goals are being moved. Try again soon.'],
};

export function createGateway(databases: Databases): Gateway {
  const { control, shard } = databases;

  // The workspace is in its shard before the control database names it. So a shard never has to guess
  // whether a workspace it does not know is new, or has moved away.
  async function addPerson(identity: Identity): Promise<void> {
    const [workspaceId, shardId] = [newId('w'), await control().shardForNew()];
    await shard(shardId).addWorkspace(workspaceId);
    if (!await control().add(identity, workspaceId, shardId)) await shard(shardId).dropUnused(workspaceId);
  }

  async function find(identity: Identity, workspaceId?: string) {
    let place = await control().find(identity, workspaceId);
    if (place.no === 'new' && workspaceId === undefined) {
      await addPerson(identity);
      place = await control().find(identity);
    }
    if (place.no !== undefined) throw new RefusedError(...REFUSED[place.no]);
    return place;
  }

  return {
    find,
    async answer(identity, request, workspaceId) {
      const { access, shardId } = await find(identity, workspaceId);
      return shard(shardId).answer(access, request);
    },
    async callTool(identity, name, args, workspaceId) {
      const { access, shardId } = await find(identity, workspaceId);
      return shard(shardId).callTool(access, name, args);
    },
    ...createMover(databases),
  };
}
