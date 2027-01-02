// Images in goals. A goal keeps only a record of each image, and its bytes are stored elsewhere: in the
// data folder (attachment-store.ts), or for a workspace in a shard (workspace-files.ts).
import type { Attachment, GoalNode, Workspace } from '../shared/types.ts';
import { attachmentBytes, inlineFile, isStoredFile, MAX_TEXT_BYTES, storedFile } from '../shared/attachments.ts';

export interface ImageBytes {
  // Returns the SHA-256 of the bytes, which is the name of the image.
  save(bytes: Uint8Array): Promise<string>;
  // An image that is not there is an error with the code ENOENT.
  read(sha256: string): Promise<Uint8Array>;
  // Optional metadata + leading bytes for HEAD requests without buffering the full file.
  head?(sha256: string): Promise<{ size: number; prefix: Uint8Array } | null>;
}

// What the routes and tools use.
export interface FileStore extends ImageBytes {
  // The inline form, for readers that expect base64 content.
  inline(attachment: Attachment): Promise<Attachment>;
  inlineWorkspace(workspace: Workspace): Promise<Workspace>;
}

type AttachmentListNode = GoalNode & { attachments: Attachment[] };

export const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';

export function attachmentLists(...trees: GoalNode[]): AttachmentListNode[] {
  const lists: AttachmentListNode[] = [];
  const walk = (node: GoalNode): void => {
    if (node.attachments) lists.push(node as AttachmentListNode);
    (node.children || []).forEach(walk);
  };
  trees.forEach(walk);
  return lists;
}

const listsOf = (workspace: Workspace) => attachmentLists(...workspace.tabs.map(tab => tab.tree));

export function storedImages(...trees: GoalNode[]): Set<string> {
  return new Set(attachmentLists(...trees).flatMap(node => node.attachments.filter(isStoredFile).map(file => file.sha256)));
}

export function createImageRecords({ save, read }: ImageBytes) {
  async function inline(attachment: Attachment): Promise<Attachment> {
    if (!isStoredFile(attachment)) return attachment;
    const bytes = await read(attachment.sha256);
    const content = attachment.encoding === 'utf8'
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      : Buffer.from(bytes).toString('base64');
    return inlineFile(attachment, content);
  }
  return {
    inline,
    // Stores inline binary files and large text files (> 256 KB), and leaves their records.
    async externalize(workspace: Workspace): Promise<void> {
      for (const node of listsOf(workspace)) {
        node.attachments = await Promise.all(node.attachments.map(async attachment => {
          if (isStoredFile(attachment)) return attachment;
          if (attachment.encoding !== 'base64' && attachment.size <= MAX_TEXT_BYTES) return attachment;
          return storedFile(attachment, await save(attachmentBytes(attachment, Math.max(attachment.size, 100 * 1024 * 1024))));
        }));
      }
    },
    // A missing image keeps its record, so one lost file never blocks a backup.
    async inlineWorkspace(workspace: Workspace): Promise<Workspace> {
      const copy = structuredClone(workspace);
      for (const node of listsOf(copy)) {
        node.attachments = await Promise.all(node.attachments.map(item => inline(item).catch(error => {
          if (isMissing(error)) return item;
          throw error;
        })));
      }
      return copy;
    },
  };
}
