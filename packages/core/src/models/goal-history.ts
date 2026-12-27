// Earlier versions of a goal: what it was before a save, never chats or other goals. They are saved
// with the goals (see sqlite/version-tables.ts).
import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { isStoredImage } from '../shared/attachments.ts';
import { isSafeId } from '../shared/short-ids.ts';
import type { GoalNode, GoalVersion, Tab } from '../shared/types.ts';
import { errorCode } from './files.ts';
import type { NewVersion } from './sqlite/version-tables.ts';

const compress = promisify(gzip);
const expand = promisify(gunzip);
export const KEPT_VERSIONS = 100;
export const VERSIONS_FOLDER = 'versions';

interface Entry extends GoalVersion { images: string[] }

function describe(id: string, savedAt: string, tree: GoalNode): Entry {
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

// The versions in a goal folder of Goaal 1.4 or older, oldest first: versions/<id>.json.gz, with a list in
// index.json. A damaged version is left out. Without a usable list, the file times stand in for the
// save times.
export async function readOldVersions(folder: string, goalId: string): Promise<{ versions: NewVersion[]; damaged: string[] }> {
  const path = join(folder, VERSIONS_FOLDER);
  const names = await readdir(path).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; });
  const listed = await readFile(join(path, 'index.json'), 'utf8').then(text => JSON.parse(text) as Entry[]).catch(() => null);
  const times = new Map(Array.isArray(listed) ? listed.map(entry => [entry?.id, entry?.savedAt]) : []);
  const versions: NewVersion[] = [];
  const damaged: string[] = [];
  for (const name of names) {
    const id = name.replace(/\.json\.gz$/, '');
    if (id === name || !isSafeId(id)) continue;
    try {
      const goal = await readFile(join(path, name));
      const savedAt = times.get(id) ?? (await stat(join(path, name))).mtime.toISOString();
      versions.push({ goalId, ...describe(id, savedAt, (await openVersion(goal)).tree), goal });
    } catch { damaged.push(join(path, name)); }
  }
  // The list has the newest first, also for versions saved in the same moment.
  const place = [...times.keys()];
  return { damaged, versions: versions.sort((a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt) || place.indexOf(b.id) - place.indexOf(a.id)) };
}
