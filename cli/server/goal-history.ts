// One small catalogue per goal. Version files hold the previous tree, never chats or other goals.
// All reads and writes run under the workspace lock.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { isStoredImage } from '../../app/src/attachments.ts';
import { isSafeId } from '../../app/src/short-ids.ts';
import type { GoalNode, GoalVersion, Tab } from '../../app/src/types.ts';
import { errorCode, writeAtomic } from './files.ts';

const compress = promisify(gzip);
const expand = promisify(gunzip);
export const KEPT_VERSIONS = 100;

interface Entry extends GoalVersion {
  images: string[];
}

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

const readTab = async (versions: string, id: string): Promise<Tab> =>
  JSON.parse((await expand(await readFile(join(versions, id + '.json.gz')))).toString('utf8'));

// The version files hold everything the index says, so a damaged index is made again from them.
// Their file times stand in for the save times.
async function rebuild(versions: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const name of await readdir(versions)) {
    const id = name.replace(/\.json\.gz$/, '');
    if (id === name || !isSafeId(id)) continue;
    try { entries.push(describe(id, (await stat(join(versions, name))).mtime.toISOString(), (await readTab(versions, id)).tree)); }
    catch { /* This version is damaged too. */ }
  }
  return entries.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
}

async function catalogue(folder: string): Promise<Entry[]> {
  const versions = join(folder, 'versions');
  let text: string;
  try { text = await readFile(join(versions, 'index.json'), 'utf8'); }
  catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  try {
    const entries: Entry[] = JSON.parse(text);
    if (Array.isArray(entries) && entries.every(e => isSafeId(e?.id) && Array.isArray(e.images))) return entries;
  } catch { /* Cut off or edited by hand. */ }
  return rebuild(versions);
}

export async function versionImages(folder: string): Promise<string[]> {
  return (await catalogue(folder)).flatMap(entry => entry.images);
}

export async function versionList(folder: string): Promise<GoalVersion[]> {
  return (await catalogue(folder)).map(({ id, title, savedAt, tasks }) => ({ id, title, savedAt, tasks }));
}

export async function readVersion(folder: string, id: string): Promise<Tab | null> {
  if (!(await catalogue(folder)).some(entry => entry.id === id)) return null;
  return readTab(join(folder, 'versions'), id);
}

export async function archiveGoal(path: string, previous: string): Promise<void> {
  const folder = dirname(path);
  const versions = join(folder, 'versions');
  const entries = await catalogue(folder);
  const { tree }: Tab = JSON.parse(previous);
  const id = randomUUID();
  entries.unshift(describe(id, (await stat(path)).mtime.toISOString(), tree));
  const expired = entries.splice(KEPT_VERSIONS);
  await mkdir(versions, { recursive: true, mode: 0o700 });
  await writeAtomic(join(versions, id + '.json.gz'), await compress(previous, { level: 1 }));
  await writeAtomic(join(versions, 'index.json'), JSON.stringify(entries));
  for (const old of expired) await unlink(join(versions, old.id + '.json.gz')).catch(() => {});
}
