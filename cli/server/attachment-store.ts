import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Attachment, GoalNode, Tab, Workspace } from '../../app/src/types.ts';
import { attachmentBytes, imageMime, inlineImage, isStoredImage, MAX_IMAGE_BYTES, SHA256_PATTERN, storedImage } from '../../app/src/attachments.ts';

// An upload is saved before the workspace that references it, so unreferenced files are kept this long.
const UNUSED_GRACE_MS = 24 * 60 * 60 * 1000;
export const UNUSED_RECORD = 'unused.json';

type AttachmentListNode = GoalNode & { attachments: Attachment[] };

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

function eachAttachmentList(workspace: Workspace | null | undefined, visit: (node: AttachmentListNode) => void): void {
  const walk = (node: GoalNode): void => {
    if (node.attachments) visit(node as AttachmentListNode);
    (node.children || []).forEach(walk);
  };
  (workspace?.tabs || []).forEach(tab => walk(tab.tree));
}

// Images are stored once per content in <data>/attachments/<sha256>, so copies share a file.
export type AttachmentStore = ReturnType<typeof createAttachmentStore>;

export function createAttachmentStore(dataDirectory: string) {
  const directory = join(dataDirectory, 'attachments');
  const path = (sha256: string): string => {
    if (!SHA256_PATTERN.test(sha256)) throw new Error('Invalid image ID.');
    return join(directory, sha256);
  };

  async function save(bytes: Buffer): Promise<string> {
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Image is too large (1 MB maximum).');
    if (!imageMime(bytes)) throw new Error('Unsupported image. Use PNG, JPEG, GIF, or WebP.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = path(sha256);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      // Refresh the time so a re-upload of a file awaiting cleanup is kept.
      const now = new Date();
      await utimes(file, now, now);
      return sha256;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return sha256;
  }

  async function read(sha256: string): Promise<Buffer> {
    try { return await readFile(path(sha256)); }
    catch (error) {
      if (errorCode(error) === 'ENOENT') throw Object.assign(new Error('Image file is missing from the attachments folder.'), { code: 'ENOENT' });
      throw error;
    }
  }

  async function inline(attachment: Attachment): Promise<Attachment> {
    return isStoredImage(attachment) ? inlineImage(attachment, (await read(attachment.sha256)).toString('base64')) : attachment;
  }

  return {
    directory,
    save,
    read,
    // Moves inline base64 images (older files, CLI/MCP, imports) out to files.
    async externalize(workspace: Workspace): Promise<void> {
      const lists: AttachmentListNode[] = [];
      eachAttachmentList(workspace, node => lists.push(node));
      for (const node of lists) {
        node.attachments = await Promise.all(node.attachments.map(async attachment =>
          attachment.kind === 'image' && !isStoredImage(attachment)
            ? storedImage(attachment, await save(Buffer.from(attachmentBytes(attachment))))
            : attachment));
      }
    },
    // The inline form, for readers that expect base64 content.
    inline,
    // A missing image file keeps its record, so one lost file never blocks a backup.
    async inlineWorkspace(workspace: Workspace): Promise<Workspace> {
      const copy = structuredClone(workspace);
      const lists: AttachmentListNode[] = [];
      eachAttachmentList(copy, node => lists.push(node));
      for (const node of lists) {
        node.attachments = await Promise.all(node.attachments.map(item => inline(item).catch(error => {
          if (errorCode(error) === 'ENOENT') return item;
          throw error;
        })));
      }
      return copy;
    },
    // Deletes images no goal uses once they have been unused for the grace period. The time an
    // image first became unused is recorded, so deleting a task never removes old images at once.
    // `otherGoals` lists goals outside the workspace whose images must stay (deleted goals).
    async sweep(workspace: Workspace, otherGoals: () => Promise<Tab[]> = async () => [],
      historicalImages: () => Promise<Set<string>> = async () => new Set()): Promise<void> {
      const used = new Set<string>();
      eachAttachmentList(workspace, node => node.attachments.forEach(item => isStoredImage(item) && used.add(item.sha256)));
      let names: string[];
      try { names = await readdir(directory); }
      catch (error) { if (errorCode(error) === 'ENOENT') return; throw error; }
      // Read only when some image looks unused.
      if (names.some(name => SHA256_PATTERN.test(name) && !used.has(name))) {
        eachAttachmentList({ tabs: await otherGoals() }, node => node.attachments.forEach(item => isStoredImage(item) && used.add(item.sha256)));
      }
      const record = join(directory, UNUSED_RECORD);
      let unused: Record<string, unknown> = {};
      try { unused = JSON.parse(await readFile(record, 'utf8')); }
      catch { unused = {}; }
      const now = Date.now();
      const cutoff = now - UNUSED_GRACE_MS;
      const next: Record<string, number> = {};
      // Consult the catalogues only when a file is actually due for removal.
      let retained: Promise<Set<string>> | undefined;
      await Promise.all(names.filter(name => SHA256_PATTERN.test(name) && !used.has(name)).map(async name => {
        const recorded = unused[name];
        const since = typeof recorded === 'number' && Number.isFinite(recorded) ? recorded : now;
        const file = join(directory, name);
        // A recent upload refreshes the file time, so it is kept too.
        if (since < cutoff && (await stat(file)).mtimeMs < cutoff) {
          retained ??= historicalImages();
          if (!(await retained).has(name)) return unlink(file).catch(() => {});
          // Check again tomorrow, after old versions may have expired.
          next[name] = now;
          return;
        }
        next[name] = since;
      }));
      if (Object.keys(next).length || Object.keys(unused).length) {
        const temporary = `${record}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
          await rename(temporary, record);
        } finally {
          await unlink(temporary).catch(() => {});
        }
      }
    },
  };
}
