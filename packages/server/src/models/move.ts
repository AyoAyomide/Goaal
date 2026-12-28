// Moves a workspace to another shard. It can stop anywhere, also in the middle of a step, and be run again.
//
//   1. The control database says that it is moving, and the old shard holds it. Nobody can use it now.
//   2. Everything is copied to the new shard, and the copy is checked.
//   3. The control database says that it is in the new shard. From here on people use the copy.
//   4. The old shard forgets it, and the move is over.
//
// The files of attachments are kept by workspace and not by shard, so they stay where they are.
import RefusedError from '../errors/refusedError.ts';
import type { Databases } from './gateway.ts';
import type { Move } from './sqlite/control-tables.ts';
import type { PagePlace } from './sqlite/move-tables.ts';

const TAKEN_OVER = 'Another try to move this workspace has taken over.';
const needs = (done: unknown): void => { if (!done) throw new RefusedError(409, TAKEN_OVER); };

export function createMover({ control, shard }: Databases) {
  async function copy({ run, workspaceId, from, to }: Move): Promise<void> {
    needs(await shard(from).holdWorkspace(workspaceId, run));
    needs(await shard(to).receiveWorkspace(workspaceId, run));
    for (let place: PagePlace | null = null, started = false; !started || place; started = true) {
      const { table, rows, next } = await shard(from).readRows(workspaceId, place);
      if (rows.length) needs(await shard(to).writeRows(workspaceId, run, table, rows));
      place = next;
    }
    for (let after: string | null = ''; after !== null;) {
      const filled: { next: string | null } | null = await shard(to).fillSearch(workspaceId, run, after);
      if (!filled) throw new RefusedError(409, TAKEN_OVER);
      after = filled.next;
    }
    await check(workspaceId, from, to);
    needs(await shard(to).openWorkspace(workspaceId, run));
  }

  // Numbers that a database gives its rows can differ, so each side goes on from its own place.
  async function check(workspaceId: string, from: string, to: string): Promise<void> {
    let places: [PagePlace | null, PagePlace | null] = [null, null];
    do {
      const [original, copied] = await Promise.all([shard(from).checkRows(workspaceId, places[0]), shard(to).checkRows(workspaceId, places[1])]);
      if (original.table !== copied.table || original.count !== copied.count || original.hash !== copied.hash || !original.next !== !copied.next) {
        throw new Error(`The copy in ${to} is not the same as the original in ${from} (table ${original.table}).`);
      }
      places = [original.next, copied.next];
    } while (places[0]);
  }

  // People go on with the original. In this order, so that a move that stops here is still known.
  async function giveUp({ run, workspaceId, from, to }: Move): Promise<void> {
    await shard(to).dropWorkspace(workspaceId, run);
    await shard(from).openWorkspace(workspaceId, run);
    await control().cancelMove(run);
  }

  async function moveWorkspace(workspaceId: string, toShardId: string): Promise<void> {
    const move = await control().startMove(workspaceId, toShardId);
    if (move === null) return;
    if ('no' in move) throw new RefusedError(409, move.no);
    if (!move.copied) {
      try { await copy(move); }
      // When this fails too, the next try sorts it out.
      catch (error) { await giveUp(move).catch(() => {}); throw error; }
      // Not above: after an error here, the copy may be in use already.
      needs(await control().useCopy(move.run));
    }
    await shard(move.from).dropWorkspace(workspaceId, move.run);
    await control().endMove(move.run);
  }

  return {
    moveWorkspace,
    async finishMoves(startedBefore = Date.now()): Promise<void> {
      for (const { workspaceId, to } of await control().unfinishedMoves(startedBefore)) {
        // An error's text can hold more than a log may have.
        try { await moveWorkspace(workspaceId, to); }
        catch (error) { console.error(`Could not finish moving workspace ${workspaceId} to ${to}: ${(error as Error).name}`); }
      }
    },
  };
}
