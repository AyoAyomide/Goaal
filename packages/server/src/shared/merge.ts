const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Merge changes by ID. Independent edits survive; deletion wins over an edit to
// the deleted item, and the last writer wins when both change the same field.
// Works on any JSON value; local and remote have the same shape, so the result does too.
export function mergeWorkspace<T>(base: unknown, local: T, remote: T): T;
export function mergeWorkspace(base: unknown, local: unknown, remote: unknown): unknown {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  if (Array.isArray(local) && Array.isArray(remote)) {
    const byId = (items: unknown[]) => new Map(items.map((item: unknown) => [(item as { id: unknown }).id, item]));
    const before = byId((base || []) as unknown[]);
    const ours = byId(local);
    const theirs = byId(remote);
    // The saved order counts, unless only this side moved items.
    const moved = (items: Map<unknown, unknown>, others: Map<unknown, unknown>) => {
      const kept = (id: unknown) => before.has(id) && items.has(id) && others.has(id);
      return !equal([...items.keys()].filter(kept), [...before.keys()].filter(kept));
    };
    const [first, second] = moved(ours, theirs) && !moved(theirs, ours) ? [ours, theirs] : [theirs, ours];
    return [...new Set([...first.keys(), ...second.keys()])].flatMap((id): unknown[] => {
      if (before.has(id) && (!ours.has(id) || !theirs.has(id))) return [];
      if (!ours.has(id)) return [theirs.get(id)];
      if (!theirs.has(id)) return [ours.get(id)];
      return [mergeWorkspace(before.get(id), ours.get(id), theirs.get(id))];
    });
  }
  if (local && remote && typeof local === 'object' && typeof remote === 'object') {
    const ours = local as Record<string, unknown>;
    const theirs = remote as Record<string, unknown>;
    const before = base as Record<string, unknown> | null | undefined;
    return Object.fromEntries([...new Set([...Object.keys(remote), ...Object.keys(local)])]
      .filter(key => !['__proto__', 'constructor', 'prototype'].includes(key))
      .map(key => [key, mergeWorkspace(before?.[key], ours[key], theirs[key])]));
  }
  return local;
}
