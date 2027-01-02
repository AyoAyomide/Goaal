// Moves goals from one workspace to another, or to Drafts, also when these are in different shards.
//
//   1. The goal is copied to where it goes, with its files, chats, work and earlier versions. Nobody sees it there yet.
//   2. It becomes a normal goal there, in one step.
//   3. It is removed where it came from, but only when nobody changed it since step 1. Otherwise the copy goes, and it starts
//      again.
//
// So a goal is never lost: when this stops anywhere, it is still where it came from. After a stop between 2 and 3 it is in
// both, and the same question again finishes it.
import { gzipSync, gunzipSync } from 'node:zlib';
import RefusedError from '../errors/refusedError.ts';
import type { Logger } from '../helpers/@logger.ts';
import { folderNamed } from '../tools/folder-named.ts';
import { changeGoalCode } from '../shared/task-links.ts';
import type { GoalNode, Tab } from '../shared/types.ts';
import type { FoundPlace, ShardOf } from './gateway.ts';
import { nodeIds } from './goal-rules.ts';
import { ALONE, idsOf, treeSaved } from './person-view.ts';
import type { Viewer } from './person-view.ts';
import type { ChatThread } from './chat-schema.ts';
import type { ShardRepository } from './shard-repository.ts';
import { emptyTeam } from './chat-team.ts';
import type { ArrivalTables, GoalPlace, GoalRow, GoalRows, GoalTable } from './sqlite/arrival-tables.ts';
import type { Access } from './sqlite/control-tables.ts';
import type { ShareTables } from './sqlite/share-tables.ts';
import type { PersonTeams } from './person-view.ts';
import { historyKey } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

const TRIES = 3;
// How many files one question to a shard copies.
const FILES_AT_ONCE = 10;

export interface Leaving { stamp: string; data: string; images: string[] }
export interface Arrival { goalId: string; run: number }
// Not thrown: on Cloudflare an error loses its status on the way from a shard, and its text is logged.
export type Answer<T> = { value: T; refused?: undefined } | { value?: undefined; refused: { status: number; message: string; code?: string } };
// The same methods, with their answers in that form.
export type RemoteMoves = { [K in keyof GoalMoves]: (...args: Parameters<GoalMoves[K]>) => Promise<Answer<Awaited<ReturnType<GoalMoves[K]>>>> };

export const answering = (moves: GoalMoves, logger: Logger): RemoteMoves => Object.fromEntries(Object.entries(moves).map(([name, method]) => [name, async (...args: unknown[]) => {
  try { return { value: await (method as (...args: unknown[]) => unknown)(...args) }; } catch (error) {
    if (error instanceof RefusedError) return { refused: { status: error.status, message: error.message, ...(error.code ? { code: error.code } : {}) } };
    logger.error('Goaal could not move a goal', error);
    return { refused: { status: 500, message: 'Goaal could not move this goal. Nothing is lost. Try again.' } };
  }
}])) as unknown as RemoteMoves;

// What a shard does for a move. `access` is what the person who moves the goal may do there.
export interface GoalMoves {
  leaveGoal(access: Access, goalId: string): Promise<Leaving | 'shared' | null>;
  goalRows(access: Access, goalId: string, from: GoalPlace | null): GoalRows;
  // gone: someone deleted it, or moved it to another place.
  removeMoved(access: Access, goalId: string, stamp: string): Promise<'removed' | 'changed' | 'gone'>;

  beginArrival(access: Access, goalId: string, stamp: string): number | 'there' | 'taken' | { old: number };
  // `from`: the workspace that the files are copied from. The answer: those that nobody has anymore.
  copyFiles(access: Access, from: string, images: string[]): Promise<string[]>;
  addRows(access: Access, arrival: Arrival, from: string, page: { table: GoalTable; rows: GoalRow[] }): Promise<void>;
  // `folder`: the ID or the exact name of a folder there.
  finishArrival(access: Access, arrival: Arrival, goal: { data: string; lostFiles: string[]; folder?: string }): Promise<void>;
  // Takes it back, also when it is a normal goal already. False: someone changed it there.
  cancelArrival(access: Access, arrival: Arrival): Promise<boolean>;
  hasGoal(access: Access, goalId: string): boolean;
  // Throws when there is no such folder.
  checkFolder(access: Access, folder: string): Promise<void>;
}

export interface MovePlace { repository: ShardRepository; shareTables: ShareTables; arrivals: ArrivalTables; teams: PersonTeams }

export function createGoalMoves(hold: <T>(access: Access, action: (place: MovePlace) => Promise<T> | T) => Promise<T>, now: (workspaceId: string) => ArrivalTables, contents: FileContents): GoalMoves {
  // Someone who puts a goal in a workspace of another person is saved there as that person: see person-view.ts.
  const viewerOf = ({ role, everyone }: Access): Viewer | null => role === 'owner' ? null : everyone!;

  function convertRow(table: GoalTable, row: GoalRow, viewer: Viewer): GoalRow {
    const { saved } = idsOf(viewer);
    const { me } = viewer;
    if (table === 'messages') return { ...row, author_id: saved(row.author_id as string) };
    if (table === 'work') {
      // Someone else is bringing this goal in: always stamp them on setBy so the owner must agree before their agents start it,
      // and pause in-progress work because active claims are dropped on cross-owner moves.
      const checkpoint = JSON.parse(row.checkpoint as string) as ChatThread['checkpoint'];
      const status = row.status === 'in_progress' ? 'paused' : row.status;
      return {
        ...row,
        status,
        checkpoint: JSON.stringify({ ...checkpoint, setBy: me }),
        agents: JSON.stringify((JSON.parse(row.agents as string) as { id: string }[]).map(agent => ({ ...agent, id: saved(agent.id) }))),
      };
    }
    return row;
  }

  return {
    checkFolder: (access, folder) => hold(access, async ({ repository }) => { folderNamed((await repository.read()).workspace?.folders, folder); }),
    hasGoal: ({ workspaceId }, goalId) => now(workspaceId).has(goalId),
    leaveGoal: (access, goalId) => hold(access, ({ shareTables, arrivals }) => {
      if (shareTables.any() && shareTables.read().shares.some(share => share.tabId === goalId)) return 'shared';
      return arrivals.leaving(goalId);
    }),
    goalRows: ({ workspaceId }, goalId, from) => now(workspaceId).rows(goalId, from),
    removeMoved: (access, goalId, stamp) => hold(access, async ({ repository, arrivals }) => {
      let isGone = false;
      try {
        await repository.update(workspace => {
          isGone = !workspace.tabs.some(tab => tab.id === goalId);
          if (isGone) return;
          arrivals.checkUnchanged(goalId, stamp);
          workspace.tabs = workspace.tabs.filter(tab => tab.id !== goalId);
        }, { history: false, also: () => arrivals.checkUnchanged(goalId, stamp) });
        return isGone ? 'gone' : 'removed';
      } catch (error) {
        if (error instanceof RefusedError && error.code === 'changed') return 'changed';
        throw error;
      }
    }),

    beginArrival: ({ workspaceId, role }, goalId, stamp) => now(workspaceId).begin(goalId, stamp, role === 'owner'),
    copyFiles: (access, from, images) => hold(access, async ({ repository }) => {
      const lost: string[] = [];
      for (const sha256 of images) {
        const bytes = await contents.get(`${from}/${sha256}`);
        if (bytes) await repository.attachments.save(bytes); else lost.push(sha256);
      }
      return lost;
    }),
    addRows: (access, { goalId, run }, from, { table, rows }) => hold(access, async ({ arrivals, teams }) => {
      const viewer = viewerOf(access);
      // Do not carry active claims across from another person's workspace; their work rows are paused above.
      if (viewer && table === 'claims') return;
      const converted: GoalRow[] = [];
      for (const row of rows) {
        if (table === 'versions') {
          const { file, ...version } = row;
          const goal = (version.goal ?? await contents.get(historyKey(from, file as string))) as Uint8Array | null;
          // One that nobody has anymore.
          if (!goal) continue;
          const tab = viewer ? JSON.parse(gunzipSync(goal).toString('utf8')) as Tab : null;
          if (tab) treeSaved(tab.tree, viewer!, null);
          converted.push({ ...version, goal: tab ? gzipSync(JSON.stringify(tab), { level: 1 }) : goal });
        } else converted.push(viewer ? convertRow(table, row, viewer) : row);
      }
      const chats = viewer && table === 'goal_chats' ? converted[0] : undefined;
      const team = chats?.team;
      if (chats) chats.team = JSON.stringify(emptyTeam(goalId));
      arrivals.add(goalId, run, table, converted);
      if (typeof team === 'string') teams.save(goalId, viewer!.me, JSON.parse(team));
    }),
    finishArrival: (access, { goalId, run }, { data, lostFiles, folder }) => hold(access, async ({ repository, arrivals }) => {
      await repository.update(workspace => {
        const tree = JSON.parse(data) as GoalNode;
        const tab: Tab = { id: goalId, tree: treeSaved(tree, access.everyone ?? ALONE, null) };
        if (folder !== undefined) tab.folderId = folderNamed(workspace.folders, folder).id;
        const taken = nodeIds(workspace);
        if ([...nodeIds({ tabs: [tab] })].some(id => taken.has(id)) || workspace.tabs.some(other => other.id === goalId)) {
          throw new RefusedError(409, 'A goal with the same ID is there already.', 'taken');
        }
        const isTaken = workspace.tabs.some(other => other.tree.code === tree.code);
        workspace.tabs.push(tab);
        if (tree.code && isTaken) changeGoalCode(workspace, goalId);
      }, { history: false, lostFiles: new Set(lostFiles), also: () => arrivals.finish(goalId, run) });
    }),
    cancelArrival: (access, { goalId, run }) => hold(access, async ({ repository, arrivals }) => {
      const { workspace } = await repository.read();
      if (!workspace?.tabs.some(tab => tab.id === goalId)) {
        arrivals.cancel(goalId, run);
        return true;
      }
      try {
        await repository.update(goals => { goals.tabs = goals.tabs.filter(tab => tab.id !== goalId); }, { history: false, also: () => arrivals.takeBack(goalId, run) });
        return true;
      } catch (error) {
        if (error instanceof RefusedError && error.code === 'changed') return false;
        throw error;
      }
    }),
  };
}

// For the gateway, which has checked that this person owns `from` and may write in `to`. The answer: the goals that are there now.
export async function moveGoals(shard: ShardOf, from: FoundPlace, to: FoundPlace, goalIds: string[], folder?: string): Promise<string[]> {
  // A shard asked for again each time: on Cloudflare, one connection may end.
  const at = ({ shardId }: FoundPlace): GoalMoves => new Proxy({} as GoalMoves, { get: (_, name: keyof GoalMoves) => async (...args: unknown[]) => {
    // On Cloudflare this is a stand-in for the shard, so its methods can only be called on it.
    const place = shard(shardId) as unknown as Record<string, (...args: unknown[]) => Promise<Answer<unknown>>>;
    const { value, refused } = await place[name]!(...args);
    if (refused) throw new RefusedError(refused.status, refused.message, refused.code);
    return value;
  } });
  const [source, target] = [at(from), at(to)];
  const both = (): RefusedError => new RefusedError(409, 'This goal changed while it was being moved, and is in both places now. Delete the one that you do not need.', 'both');

  const missing = (): RefusedError => new RefusedError(404, 'This goal does not exist (anymore).', 'goal');

  // False: it changed in the meantime.
  async function moveGoal(goalId: string): Promise<boolean> {
    const goal = await source.leaveGoal(from.access, goalId);
    if (goal === 'shared') throw new RefusedError(409, 'This goal is shared by code. Stop sharing it before you move it.', 'shared');
    // An earlier try moved it, and its answer got lost.
    if (!goal) {
      if (await target.hasGoal(to.access, goalId)) return true;
      throw missing();
    }
    // Before anything there changes.
    if (folder !== undefined) await target.checkFolder(to.access, folder);
    let run = await target.beginArrival(to.access, goalId, goal.stamp);
    if (typeof run === 'object') run = await target.cancelArrival(to.access, { goalId, run: run.old }) ? await target.beginArrival(to.access, goalId, goal.stamp) : 'taken';
    if (run === 'taken' || typeof run === 'object') throw new RefusedError(409, 'A goal with the same ID is there already.', 'taken');
    if (run === 'there') {
      if (await source.removeMoved(from.access, goalId, goal.stamp) !== 'changed') return true;
      throw both();
    }
    const arrival: Arrival = { goalId, run };
    try {
      const lostFiles: string[] = [];
      for (let index = 0; index < goal.images.length; index += FILES_AT_ONCE) lostFiles.push(...await target.copyFiles(to.access, from.access.workspaceId, goal.images.slice(index, index + FILES_AT_ONCE)));
      for (let place: GoalPlace | null = null, started = false; !started || place; started = true) {
        const { next, ...page }: GoalRows = await source.goalRows(from.access, goalId, place);
        if (page.rows.length) await target.addRows(to.access, arrival, from.access.workspaceId, page);
        place = next;
      }
      await target.finishArrival(to.access, arrival, { data: goal.data, lostFiles, ...(folder === undefined ? {} : { folder }) });
    } catch (error) {
      // The next try sorts it out when this fails too.
      try { await target.cancelArrival(to.access, arrival); } catch { /* Nobody sees it, and it goes away by itself. */ }
      throw error;
    }
    const result = await source.removeMoved(from.access, goalId, goal.stamp);
    if (result === 'removed') return true;
    // Another move took it elsewhere, or someone deleted it. So it must not stay here, unless someone changed it here already.
    if (result === 'gone') {
      if (await target.cancelArrival(to.access, arrival)) throw missing();
      return true;
    }
    if (!await target.cancelArrival(to.access, arrival)) throw both();
    return false;
  }

  const moved: string[] = [];
  for (const goalId of new Set(goalIds)) {
    let tries = 0;
    while (!await moveGoal(goalId)) if (++tries === TRIES) throw new RefusedError(409, 'This goal changes all the time now. Try again when nobody works on it.', 'changed');
    moved.push(goalId);
  }
  return moved;
}
