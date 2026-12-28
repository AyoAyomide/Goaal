// The files of one workspace in a shard. The database knows which there are (sqlite/file-tables.ts), and a
// folder or a bucket holds their contents. Two workspaces never share contents, also when they are the
// same: so nobody can find out what others have, and moving a workspace to another shard moves no files.
import { createHash } from 'node:crypto';
import type { GoalLimits } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { imageMime, isStoredImage, MAX_IMAGE_BYTES, SHA256_PATTERN } from '../shared/attachments.ts';
import type { Workspace } from '../shared/types.ts';
import type { Before } from './goal-rules.ts';
import type { FileTables } from './sqlite/file-tables.ts';
import { attachmentLists, createImageRecords, storedImages } from './stored-images.ts';

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

// Where contents are: a folder (node/file-folder.ts) or Cloudflare R2 (cloudflare/bucket.ts).
export interface FileContents {
  put(key: string, bytes: Uint8Array): Promise<void>;
  // Null: not there.
  get(key: string): Promise<Uint8Array | null>;
  // Fine when it is not there.
  delete(key: string): Promise<void>;
  // Everything of one workspace.
  deleteAll(workspaceId: string): Promise<void>;
  // The most image bytes that fit in one export, if there is a limit.
  maxExportBytes?: number;
}

// Apart from the images, so that nobody can ask for one as an image.
export const historyKey = (workspaceId: string, file: string): string => `${workspaceId}/history/${file}`;

export type WorkspaceFiles = ReturnType<typeof createWorkspaceFiles>;

// Two changes must not run at once: shard-repository.ts puts them in the workspace's queue.
export function createWorkspaceFiles(workspaceId: string, table: Omit<FileTables, 'saveGoal'>, contents: FileContents, limits: Pick<GoalLimits, 'fileBytes'>) {
  const key = (sha256: string): string => `${workspaceId}/${sha256}`;

  async function save(bytes: Uint8Array): Promise<string> {
    if (bytes.length > MAX_IMAGE_BYTES) throw new RefusedError(413, 'Image is too large (1 MB maximum).');
    if (!imageMime(bytes)) throw new RefusedError(400, 'Unsupported image. Use PNG, JPEG, GIF, or WebP.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const isStored = table.begin(sha256, bytes.length, limits.fileBytes, Date.now());
    if (isStored === null) throw new RefusedError(413, `You can store ${limits.fileBytes / MB} MB of files here, and this one does not fit. Files you delete make room later, once no earlier version of a goal uses them.`);
    if (!isStored) {
      await contents.put(key(sha256), bytes);
      table.setReady(sha256);
    }
    return sha256;
  }

  async function read(sha256: string): Promise<Uint8Array> {
    const bytes = SHA256_PATTERN.test(sha256) && table.isReady(sha256) ? await contents.get(key(sha256)) : null;
    if (!bytes) throw Object.assign(new Error('Image file is missing.'), { code: 'ENOENT' });
    return bytes;
  }

  const records = createImageRecords({ save, read });
  return {
    save, read, ...records,
    // An earlier version of a goal. Null: it is not there, such as after going back to a very old backup.
    readHistory: (file: string): Promise<Uint8Array | null> => contents.get(historyKey(workspaceId, file)),
    async inlineWorkspace(workspace: Workspace): Promise<Workspace> {
      const { maxExportBytes } = contents;
      const size = attachmentLists(...workspace.tabs.map(tab => tab.tree)).flatMap(node => node.attachments.filter(isStoredImage)).reduce((sum, image) => sum + image.size, 0);
      if (maxExportBytes !== undefined && size > maxExportBytes) throw new RefusedError(413, `Your goals have more than ${maxExportBytes / MB} MB of images, which is too much for one export.`);
      return records.inlineWorkspace(workspace);
    },
    // A goal may only get images that are stored here. One that lost its image can still be edited.
    checkNew(workspace: Workspace, before: Before): void {
      const missing = [...storedImages(...workspace.tabs.map(tab => tab.tree))].filter(sha256 => !table.isReady(sha256));
      if (!missing.length) return;
      const old = storedImages(...[...before.goals.values()].map(json => JSON.parse(json).tree));
      if (missing.some(sha256 => !old.has(sha256))) throw new RefusedError(422, 'An image in your goals is not stored here. Add it again.');
    },
    unused: (now: number): string[] => table.unused(now, now - DAY),
    // Does nothing when the file is in use again.
    async remove(sha256: string, now: number): Promise<void> {
      if (!table.beginRemoval(sha256, now - DAY)) return;
      await contents.delete(key(sha256));
      table.remove(sha256);
    },
  };
}
