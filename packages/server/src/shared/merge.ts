import { hasOwnParts } from './task-state.ts';
import type { GoalNode } from './types.ts';

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Merge changes by ID. Independent edits survive; deletion wins over an edit to
// the deleted item, and the last writer wins when both change the same field.
// Works on any JSON value; local and remote have the same shape, so the result does too.
export function mergeWorkspace<T>(base: unknown, local: T, remote: T): T {
  return merge(base, local, remote) as T;
}

// inGoal: the tasks have the same parents on both sides, so nothing has to look for moves.
function merge(base: unknown, local: unknown, remote: unknown, inGoal = false): unknown {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  if (!inGoal && isTask(local) && isTask(remote) && local.id === remote.id) return mergeGoal(isTask(base) ? base : undefined, local, remote);
  if (Array.isArray(local) && Array.isArray(remote)) {
    const byId = (items: unknown[]) => new Map(items.map((item: unknown) => [(item as { id: unknown }).id, item]));
    const before = byId((base || []) as unknown[]);
    const ours = byId(local);
    const theirs = byId(remote);
    return mergeOrder([...before.keys()], [...ours.keys()], [...theirs.keys()]).flatMap((id): unknown[] => {
      if (before.has(id) && (!ours.has(id) || !theirs.has(id))) return [];
      if (!ours.has(id)) return [theirs.get(id)];
      if (!theirs.has(id)) return [ours.get(id)];
      return [merge(before.get(id), ours.get(id), theirs.get(id), inGoal)];
    });
  }
  if (local && remote && typeof local === 'object' && typeof remote === 'object') {
    const merged = mergeFields(base, local, remote, inGoal);
    return isTask(local) && isTask(remote) ? withOwnWork(merged as unknown as GoalNode, isTask(base) ? base : undefined, local, remote) : merged;
  }
  return local;
}

function mergeFields(base: unknown, local: object, remote: object, inGoal: boolean): Record<string, unknown> {
  const ours = local as Record<string, unknown>;
  const theirs = remote as Record<string, unknown>;
  const before = base as Record<string, unknown> | null | undefined;
  return Object.fromEntries([...new Set([...Object.keys(remote), ...Object.keys(local)])]
    .filter(key => !['__proto__', 'constructor', 'prototype'].includes(key))
    .map(key => [key, merge(before?.[key], ours[key], theirs[key], inGoal)]));
}

// Whether a task's own work is done is in `completed` while it has no parts, and in `ownWorkDone` once it
// has some. So the two are merged as one answer, and written where the merged task needs it.
function withOwnWork(merged: GoalNode, base: GoalNode | undefined, local: GoalNode, remote: GoalNode): GoalNode {
  const ownWork = (node: GoalNode | undefined): boolean | undefined => node && (node.ownWorkDone ?? (node.completed && !hasOwnParts(node) ? true : undefined));
  const [before, ours, theirs] = [base, local, remote].map(ownWork);
  if (before === undefined && ours === undefined && theirs === undefined) return merged;
  const both = ours !== before && theirs !== before;
  const own = both && (ours || theirs) ? true : ours === before ? theirs : ours;
  delete merged.ownWorkDone;
  if (hasOwnParts(merged) || (own && merged.review)) {
    if (own !== undefined) merged.ownWorkDone = own;
  } else if (own) merged.completed = true;
  // It was reopened, or only looked finished.
  else if (own === false || before) merged.completed = false;
  return merged;
}

// The IDs of both lists. The saved order counts, unless only this side moved items.
function mergeOrder(before: unknown[], ours: unknown[], theirs: unknown[]): unknown[] {
  const [known, here, there] = [new Set(before), new Set(ours), new Set(theirs)];
  const kept = (id: unknown): boolean => known.has(id) && here.has(id) && there.has(id);
  const moved = (items: unknown[]): boolean => !equal(items.filter(kept), before.filter(kept));
  const [first, second] = moved(ours) && !moved(theirs) ? [ours, theirs] : [theirs, ours];
  return [...new Set([...first, ...second])];
}

const isTask = (value: unknown): value is GoalNode =>
  Boolean(value) && typeof value === 'object' && typeof (value as GoalNode).id === 'string' && Array.isArray((value as GoalNode).children);

type Places = Map<string, { node: GoalNode; parent: string | null }>;

// Every task of a goal with its parent, from the top.
function placesIn(root: GoalNode | undefined): Places {
  const found: Places = new Map();
  const walk = (node: GoalNode, parent: string | null): void => {
    found.set(node.id, { node, parent });
    for (const child of node.children ?? []) walk(child, node.id);
  };
  if (root) walk(root, null);
  return found;
}

// A task can have another parent on one side. Then each task first gets one parent, and after that
// its fields are merged as always. So a move loses no edit, and a task is never there twice:
//   - moved on one side: it goes there. Moved on both: this side's place counts.
//   - one side moved it under a task that the other deleted: it stays where the other has it.
//   - one side moved it and the other deleted it: it stays deleted.
//   - two moves that would put tasks inside each other: only this side's move counts.
function mergeGoal(base: GoalNode | undefined, local: GoalNode, remote: GoalNode): GoalNode {
  const before = placesIn(base);
  const ours = placesIn(local);
  const theirs = placesIn(remote);
  const inBoth = (id: string): boolean => ours.has(id) && theirs.has(id);
  const moved = (side: Places, id: string): boolean => side.get(id)!.parent !== before.get(id)?.parent;
  const shared = [...theirs.keys()].filter(id => inBoth(id) && id !== local.id);
  const hasMoves = [ours, theirs].some(side => [...side.keys()].some(id => before.has(id) && moved(side, id)))
    || shared.some(id => ours.get(id)!.parent !== theirs.get(id)!.parent);
  if (!hasMoves) return merge(base, local, remote, true) as GoalNode;

  // The tasks that stay, with their parents: those both sides have, and new ones under a task that stays.
  const parents = new Map<string, string | null>();
  for (const side of [ours, theirs]) {
    for (const [id, { parent }] of side) {
      if (!parents.has(id) && (inBoth(id) || (!before.has(id) && parent !== null && parents.has(parent)))) parents.set(id, parent);
    }
  }
  // First every task goes where this side has it, or to the nearest task above that stays. The goal always does.
  const homeless = new Set(shared.filter(id => !parents.has(parents.get(id)!)));
  for (const id of homeless) {
    let above = ours.get(id)!.parent!;
    while (!parents.has(above)) above = ours.get(above)!.parent!;
    parents.set(id, above);
  }
  // Then the other side's moves, one by one, so that no task ends up inside itself.
  const isInside = (id: string, task: string): boolean => {
    for (let at: string | null = id; at !== null; at = parents.get(at)!) if (at === task) return true;
    return false;
  };
  for (const id of shared) {
    const there = theirs.get(id)!.parent!;
    if ((homeless.has(id) || !moved(ours, id)) && parents.has(there) && !isInside(there, id)) parents.set(id, there);
  }

  const under = new Map([...parents.keys()].map(id => [id, new Set<string>()]));
  for (const [id, parent] of parents) if (parent !== null) under.get(parent)!.add(id);
  // In the order of both sides. A task that neither side has in this place goes last.
  const childrenOf = (id: string): string[] => {
    const here = under.get(id)!;
    const listed = (side: Places): string[] => (side.get(id)?.node.children ?? []).map(child => child.id).filter(child => here.has(child));
    const [first, mine, other] = [listed(before), listed(ours), listed(theirs)];
    // The other side added nothing here and kept the order, so this side's list has every place right.
    const sameThere = other.every(child => mine.includes(child)) && equal(other, first.filter(child => other.includes(child)));
    return [...new Set([...(sameThere ? mine : mergeOrder(first, mine, other)) as string[], ...here])];
  };
  const build = (id: string): GoalNode => {
    const [first, mine, other] = [before, ours, theirs].map(side => side.has(id) ? { ...side.get(id)!.node, children: [] } : undefined);
    if (!mine || !other) return { ...(mine ?? other)!, children: childrenOf(id).map(build) };
    const node = (equal(mine, first) ? other : equal(other, first) || equal(mine, other) ? mine : mergeFields(first, mine, other, true)) as GoalNode;
    return withOwnWork({ ...node, children: childrenOf(id).map(build) }, before.get(id)?.node, ours.get(id)!.node, theirs.get(id)!.node);
  };
  return build(local.id);
}
