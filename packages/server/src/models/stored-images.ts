// Images in goals. A goal keeps only a record of each image, and its bytes are stored elsewhere: in the
// data folder (attachment-store.ts), or for a workspace in a shard (workspace-files.ts).
import type { Attachment, GoalNode, Workspace } from '../shared/types.ts';
import { attachmentBytes, inlineImage, isStoredImage, storedImage } from '../shared/attachments.ts';

export interface ImageBytes {
  // Returns the SHA-256 of the bytes, which is the name of the image.
  save(bytes: Uint8Array): Promise<string>;
  // An image that is not there is an error with the code ENOENT.
  read(sha256: string): Promise<Uint8Array>;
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
  return new Set(attachmentLists(...trees).flatMap(node => node.attachments.filter(isStoredImage).map(image => image.sha256)));
}

export function createImageRecords({ save, read }: ImageBytes) {
  async function inline(attachment: Attachment): Promise<Attachment> {
    return isStoredImage(attachment) ? inlineImage(attachment, Buffer.from(await read(attachment.sha256)).toString('base64')) : attachment;
  }
  return {
    inline,
    // Stores inline base64 images (older files, CLI/MCP, imports), and leaves their records.
    async externalize(workspace: Workspace): Promise<void> {
      for (const node of listsOf(workspace)) {
        node.attachments = await Promise.all(node.attachments.map(async attachment =>
          attachment.kind === 'image' && !isStoredImage(attachment)
            ? storedImage(attachment, await save(attachmentBytes(attachment)))
            : attachment));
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
