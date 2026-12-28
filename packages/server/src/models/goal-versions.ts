// Earlier versions of a goal: what it was before a save, never chats or other goals. They are saved
// with the goals (see sqlite/version-tables.ts).
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { isStoredImage } from '../shared/attachments.ts';
import type { GoalNode, GoalVersion, Tab } from '../shared/types.ts';
import type { NewVersion } from './sqlite/version-tables.ts';

const compress = promisify(gzip);
const expand = promisify(gunzip);
export const KEPT_VERSIONS = 100;

export interface VersionEntry extends GoalVersion { images: string[] }

export function describe(id: string, savedAt: string, tree: GoalNode): VersionEntry {
  const images = new Set<string>();
  let count = 0;
  const visit = (node: GoalNode): void => {
    count++;
    for (const file of node.attachments ?? []) if (isStoredImage(file)) images.add(file.sha256);
    node.children?.forEach(visit);
  };
  visit(tree);
  return { id, title: tree.title.slice(0, 160), tasks: count - 1, savedAt, images: [...images] };
}

export const openVersion = async (goal: Uint8Array): Promise<Tab> => JSON.parse((await expand(goal)).toString('utf8'));

// `previous` is the goal as JSON, and `savedAt` when it was saved.
export async function newVersion(goalId: string, savedAt: string, previous: string): Promise<NewVersion> {
  return { goalId, ...describe(randomUUID(), savedAt, (JSON.parse(previous) as Tab).tree), goal: await compress(previous, { level: 1 }) };
}
