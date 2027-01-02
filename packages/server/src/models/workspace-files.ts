// The files of one workspace in a shard. The database knows which there are (sqlite/file-tables.ts), and a
// folder or a bucket holds their contents. Two workspaces never share contents, also when they are the
// same: so nobody can find out what others have, and moving a workspace to another shard moves no files.
import { createHash } from 'node:crypto';
import type { GoalLimits } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { formatBytes, isStoredFile, SHA256_PATTERN } from '../shared/attachments.ts';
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
  // Optional: total size and leading bytes without reading the full file (for HEAD requests).
  head?(key: string): Promise<{ size: number; prefix: Uint8Array } | null>;
  // Fine when it is not there.
  delete(key: string): Promise<void>;
  // Everything of one workspace.
  deleteAll(workspaceId: string): Promise<void>;
  // The most stored file bytes that fit in one export, if there is a limit.
  maxExportBytes?: number;
}

// Apart from the attachments, so that nobody can ask for one as an attachment.
export const historyKey = (workspaceId: string, file: string): string => `${workspaceId}/history/${file}`;

export type WorkspaceFiles = ReturnType<typeof createWorkspaceFiles>;

// Two changes must not run at once: shard-repository.ts puts them in the workspace's queue.
export function createWorkspaceFiles(workspaceId: string, table: Omit<FileTables, 'saveGoal'>, contents: FileContents, limits: Pick<GoalLimits, 'fileBytes' | 'maxFileBytes'>) {
  const key = (sha256: string): string => `${workspaceId}/${sha256}`;

  async function save(bytes: Uint8Array): Promise<string> {
    if (bytes.length > limits.maxFileBytes) throw new RefusedError(413, `File is too large (${formatBytes(limits.maxFileBytes)} maximum).`);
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
    if (!bytes) throw Object.assign(new Error('File is missing.'), { code: 'ENOENT' });
    return bytes;
  }

  async function head(sha256: string): Promise<{ size: number; prefix: Uint8Array } | null> {
    if (!SHA256_PATTERN.test(sha256) || !table.isReady(sha256)) return null;
    if (contents.head) return contents.head(key(sha256));
    const bytes = await contents.get(key(sha256));
    return bytes ? { size: bytes.length, prefix: bytes.subarray(0, 64) } : null;
  }

  const records = createImageRecords({ save, read });
  return {
    save, read, head, ...records,
    // An earlier version of a goal. Null: it is not there, such as after going back to a very old backup.
    readHistory: (file: string): Promise<Uint8Array | null> => contents.get(historyKey(workspaceId, file)),
    async inlineWorkspace(workspace: Workspace): Promise<Workspace> {
      const { maxExportBytes } = contents;
      const size = attachmentLists(...workspace.tabs.map(tab => tab.tree)).flatMap(node => node.attachments.filter(isStoredFile)).reduce((sum, file) => sum + file.size, 0);
      if (maxExportBytes !== undefined && size > maxExportBytes) throw new RefusedError(413, `Your goals have more than ${maxExportBytes / MB} MB of files, which is too much for one export.`);
      return records.inlineWorkspace(workspace);
    },
    // A goal may only get files that are stored here. One that lost its file can still be edited.
    checkNew(workspace: Workspace, before: Before, lost?: Set<string>): void {
      const missing = [...storedImages(...workspace.tabs.map(tab => tab.tree))].filter(sha256 => !table.isReady(sha256) && !lost?.has(sha256));
      if (!missing.length) return;
      const old = storedImages(...[...before.goals.values()].map(json => JSON.parse(json).tree));
      if (missing.some(sha256 => !old.has(sha256))) throw new RefusedError(422, 'A file in your goals is not stored here. Add it again.');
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
