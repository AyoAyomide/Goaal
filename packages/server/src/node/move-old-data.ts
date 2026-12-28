// Moves what Goaal saved on this computer before it used the control and shard databases: goaal.db, or the files
// of Goaal 1.4 or older. The steps are in an order that never leaves the goals in doubt:
//
//   1. Copy everything old to the backups folder, and read it from there.
//   2. Put it in a shard in one step, and check it there.
//   3. Name it in the control database. Only this switches over.
//   4. Remove the old files, and write a marker that older versions of Goaal refuse.
//
// When a step before the third fails, or the computer stops, the old files are the goals and the next start
// tries again. After it, the next start puts what is left of the old files in the backups folder.
import { constants } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { exists, lockFile, moveFolder, writeAtomic } from '../models/files.ts';
import { copyGoaalDatabase } from '../models/old-data/goaal-db.ts';
import { DATABASE_FILE, INDEX_FORMAT, LAYOUT_VERSION, layoutOf, OLD_ENTRIES, readOldData, WORKSPACE_FILE } from '../models/old-data/read-old-data.ts';
import type { OldData } from '../models/old-data/read-old-data.ts';
import { goalBytes } from '../models/goal-rules.ts';
import { attachmentLists, storedImages } from '../models/stored-images.ts';
import { attachmentBytes, isStoredImage, SHA256_PATTERN, storedImage } from '../shared/attachments.ts';
import type { FileContents } from '../models/workspace-files.ts';
import type { StoredFile } from '../models/sqlite/load-workspace.ts';
import type { Tab } from '../shared/types.ts';
import { BACKUPS_FOLDER } from './backups.ts';

const IMAGES_FOLDER = 'attachments';
const MARKER = JSON.stringify({ format: INDEX_FORMAT, version: LAYOUT_VERSION, database: 'control.db' }, null, 2) + '\n';

export interface NewHome {
  // Whether this computer's goals are in the new databases already.
  isMoved(): boolean;
  // Removes what a move that stopped half-way left. Changes nothing after a move that worked.
  clear(): Promise<void>;
  // The ID for the workspace to move to. It is noted first, so that clear() knows it.
  begin(): Promise<string>;
  contents: FileContents;
  load(workspaceId: string, data: OldData, files: StoredFile[]): void;
  // From here on, the new databases are the goals.
  switchTo(workspaceId: string): void;
  // Nothing was saved before: starts empty.
  startEmpty(): Promise<unknown>;
  // Puts goals from a backup in place of the ones there are.
  restore(tabs: Tab[]): Promise<void>;
}

// A goal over this can still be opened, but it only saves changes that make it smaller.
export interface MoveOptions { maxGoalBytes: number; say(message: string): void; onStart?(): void }

async function backUp(directory: string): Promise<string> {
  const target = join(directory, BACKUPS_FOLDER, `before-shards-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const partial = `${target}.partial`;
  await mkdir(partial, { recursive: true, mode: 0o700 });
  try {
    for (const name of OLD_ENTRIES) {
      if (!await exists(join(directory, name))) continue;
      if (name === DATABASE_FILE) copyGoaalDatabase(join(directory, name), join(partial, name));
      // Shares the disk space where the disk can do that.
      else await cp(join(directory, name), join(partial, name), { recursive: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: source => !source.endsWith('.tmp') });
    }
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw new Error(`Could not make a backup: ${(error as Error).message}`, { cause: error });
  }
  return target;
}

// The images that goals, deleted goals and earlier versions show. An image that is missing already does not stop the move.
async function moveImages(from: string, workspaceId: string, { tabs, deleted, versions, problems }: OldData, contents: FileContents): Promise<StoredFile[]> {
  const files = new Map<string, StoredFile>();
  const put = async (bytes: Uint8Array): Promise<string> => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (files.has(sha256)) return sha256;
    const key = `${workspaceId}/${sha256}`;
    await contents.put(key, bytes);
    const saved = await contents.get(key);
    if (!saved || Buffer.compare(saved, bytes) !== 0) throw new Error('the copy of an image is not the same');
    files.set(sha256, { sha256, size: bytes.length });
    return sha256;
  };
  const trees = [...tabs, ...deleted].map(goal => goal.tree);
  // Goaal 1.0 kept images inside the goals.
  for (const node of attachmentLists(...trees)) {
    node.attachments = await Promise.all(node.attachments.map(async file =>
      file.kind === 'image' && !isStoredImage(file) ? storedImage(file, await put(attachmentBytes(file))) : file));
  }
  const wanted = new Set([...storedImages(...trees), ...versions.flatMap(version => version.images)].filter(sha256 => SHA256_PATTERN.test(sha256)));
  for (const sha256 of wanted) {
    if (files.has(sha256)) continue;
    const bytes = await readFile(join(from, IMAGES_FOLDER, sha256)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!bytes) problems.push(`the image ${sha256.slice(0, 8)}… (it was missing already)`);
    else if (await put(bytes) !== sha256) problems.push(`the image ${sha256.slice(0, 8)}… (it is damaged)`);
  }
  return [...files.values()];
}

async function markMoved(directory: string): Promise<void> {
  await writeAtomic(join(directory, WORKSPACE_FILE), MARKER);
}

const OLD_FILES = [...OLD_ENTRIES.filter(name => name !== WORKSPACE_FILE), `${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`];

// The backup has all of it.
async function removeOld(directory: string): Promise<void> {
  // First, so that an older Goaal never sees a folder without its goals.
  await markMoved(directory);
  for (const name of OLD_FILES) await rm(join(directory, name), { recursive: true, force: true });
}

// Old files next to goals that have moved: a move that stopped before its last step, or files that someone
// copied back. Nobody can tell which, so they are kept.
async function setAside(directory: string, say: MoveOptions['say']): Promise<void> {
  await markMoved(directory);
  const target = join(directory, BACKUPS_FOLDER, `old-files-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of OLD_FILES) if (await exists(join(directory, name))) await moveFolder(join(directory, name), join(target, name));
  say(`Your goals are in the new databases already. Older files that were next to them are in ${target} now.`);
}

const hasOldFiles = async (directory: string): Promise<boolean> => {
  const names = await readdir(directory);
  return OLD_FILES.some(name => names.includes(name));
};

// Also puts back goals from a backup that someone copied over workspace.json, after the move.
export async function moveOldData(directory: string, home: NewHome, { maxGoalBytes, say, onStart }: MoveOptions): Promise<void> {
  const file = join(directory, WORKSPACE_FILE);
  if (home.isMoved() && await layoutOf(directory) === 'moved' && !await hasOldFiles(directory)) return;
  // Every version of Goaal that writes to this folder takes the same lock.
  const release = await lockFile(file);
  try {
    const layout = await layoutOf(directory);
    if (home.isMoved()) {
      if (layout === 'single') await home.restore((await readOldData(directory))!.tabs);
      if (await hasOldFiles(directory)) await setAside(directory, say);
      else await markMoved(directory);
      return await home.clear();
    }
    if (layout === 'moved') throw new Error(`The goals of this folder are missing: control.db has none. Restore control.db and shard_0.db from the ${BACKUPS_FOLDER} folder first.`);
    await home.clear();
    if (layout === 'none' && !await hasOldFiles(directory)) {
      await home.startEmpty();
      return await markMoved(directory);
    }
    onStart?.();

    const backup = await backUp(directory);
    let moved = false;
    try {
      const data = await readOldData(backup, directory);
      if (data) {
        const workspaceId = await home.begin();
        const files = await moveImages(backup, workspaceId, data, home.contents);
        home.load(workspaceId, data, files);
        home.switchTo(workspaceId);
        for (const problem of data.problems) say(`Could not read ${problem}. What is left of it is only in ${backup} now.`);
        for (const { tree } of data.tabs) {
          const size = goalBytes(tree);
          if (size > maxGoalBytes) say(`The goal "${tree.title.slice(0, 80)}" is ${(size / 1024 / 1024).toFixed(1)} MB. The most is ${maxGoalBytes / 1024 / 1024} MB now. You can open it, but to change it, first make it smaller: move tasks or files to another goal.`);
        }
      } else await home.startEmpty();
      moved = true;
    } catch (error) {
      await home.clear().catch(() => {});
      throw new Error(`Could not move your goals to the new databases: ${(error as Error).message}. Nothing was changed, and your goals are still in ${directory}.`, { cause: error });
    } finally {
      // The next start makes a new one: without this, each try would leave a full copy.
      if (!moved) await rm(backup, { recursive: true, force: true });
    }
    await removeOld(directory);
    await home.clear();
  } finally { await release(); }
}
