// Non-visual attachment logic for the web app, moved from the legacy src/attachment-ui.ts:
// reading picked files into attachments (uploading images to /api/attachments), inlining
// image bytes for backups, downloads, size labels, and SAFE HTML for previews:
// Safe preview HTML comes from rich-text.ts, which loads only when a preview opens.
import { apiFetch, apiUrl, inCloud } from '../local-api.ts';
import { attachmentFormat, attachmentBytes, createAttachment, imagePath, inlineImage, isStoredImage, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, storedImage, validAttachments, attachmentLoaded, ATTACHMENT_ACCEPT } from '../../../server/src/shared/attachments.ts';
import type { Attachment, GoalNode, Workspace } from '../../../server/src/shared/types.ts';

export { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, attachmentLoaded, validAttachments, isStoredImage, imagePath };

export const escapeHtml = (text: unknown): string => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[char]);

// "script-language · 1.2 KB", "image · 300 B", "markdown · 4.0 KB"
export const attachmentLabel = (file: Attachment): string => `${file.kind === 'script' ? file.language : file.kind} · ${file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KB`}`;

// Online, an image needs the guest's token, which <img> and links can't send.
async function cloudImage(sha256: string, mime: string): Promise<Blob> {
  const response = await apiFetch(imagePath(sha256), { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Image request failed (${response.status}).`);
  return new Blob([await response.arrayBuffer()], { type: mime });
}

export async function downloadAttachment(file: Attachment): Promise<void> {
  const isLink = isStoredImage(file) && !inCloud;
  const url = isLink ? apiUrl(imagePath(file.sha256!)) : URL.createObjectURL(isStoredImage(file)
    ? await cloudImage(file.sha256, 'application/octet-stream') : new Blob([attachmentBytes(file)], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  if (!isLink) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// An object URL for showing an image attachment, and how to release it. Stored images use
// their /api/attachments/<sha256> path (nothing to release), except online.
export async function attachmentImageUrl(file: Attachment): Promise<{ url: string; revoke: () => void }> {
  if (isStoredImage(file) && !inCloud) return { url: apiUrl(imagePath(file.sha256)), revoke: () => {} };
  const url = URL.createObjectURL(isStoredImage(file) ? await cloudImage(file.sha256, file.mime) : new Blob([attachmentBytes(file)], { type: file.mime }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

// What a preview dialog shows for an attachment. Throws 'Invalid attachment.' for a record
// that fails validation (as the legacy previewAttachment did).
export type AttachmentPreview =
  | { kind: 'image'; file: Attachment; label: string }
  | { kind: 'markdown'; file: Attachment; label: string; html: string }
  | { kind: 'script'; file: Attachment; label: string; html: string };

export async function attachmentPreview(value: Attachment): Promise<AttachmentPreview> {
  if (!validAttachments([value])) throw new Error('Invalid attachment.');
  const file = value;
  const label = attachmentLabel(file);
  if (file.kind === 'image') return { kind: 'image', file, label };
  const { highlightCode, renderMarkdown } = await import('./rich-text.ts');
  // Markdown and script attachments always carry content.
  if (file.kind === 'markdown') return { kind: 'markdown', file, label, html: renderMarkdown(file.content!) };
  return { kind: 'script', file, label, html: highlightCode(file.content!, file.language) };
}

export const IMAGE_DECODE_ERROR = 'This image could not be decoded. Download it to inspect the original file.';
export const UNLOADED_ATTACHMENT_NOTE = 'Opens after reconnecting to the file';
export const EMPTY_ATTACHMENTS_NOTE = 'Scripts, images, and Markdown';

export async function readAttachment(file: File): Promise<Attachment> {
  const format = attachmentFormat(file.name);
  if (file.size > (format.kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const content = format.encoding === 'base64' ? toBase64(bytes) : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const attachment = createAttachment({ name: file.name, content, encoding: format.encoding });
  return format.kind === 'image' ? storedImage(attachment, await uploadImage(bytes)) : attachment;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}

// Images are saved as their own files before the task records them.
async function uploadImage(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  let response;
  try {
    response = await apiFetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error('Images are saved to the Goaal file. Reconnect, then try again.');
  }
  const result: { error?: string; sha256: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Image upload failed (${response.status}).`);
  return result.sha256;
}

function nodesWithAttachments(trees: GoalNode[]): GoalNode[] {
  const found: GoalNode[] = [];
  const walk = (node: GoalNode): void => { if (node.attachments) found.push(node); (node.children || []).forEach(walk); };
  trees.forEach(walk);
  return found;
}

// Stores the images of goals from a file, and leaves only their records in the goals. With the images inside,
// the goals can be too large to save. A record of an image that is not stored here would stop every save, so it
// is taken out. Returns the names of those.
export async function storeImages(trees: GoalNode[]): Promise<string[]> {
  const missing: string[] = [];
  for (const node of nodesWithAttachments(trees)) {
    const kept = await Promise.all(node.attachments!.map(async attachment => {
      if (attachment.kind !== 'image') return attachment;
      if (!isStoredImage(attachment)) return storedImage(attachment, await uploadImage(attachmentBytes(attachment)));
      const response = await apiFetch(imagePath(attachment.sha256), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (response.status === 404) { missing.push(attachment.name); return null; }
      if (!response.ok) throw new Error(`Could not check ${attachment.name} (${response.status}).`);
      return attachment;
    }));
    node.attachments = kept.filter(attachment => attachment !== null);
  }
  return missing;
}

// Backups carry image bytes inline so they can be imported on another machine.
// A missing image file keeps its record, so one lost file never blocks a backup. The file with one goal leaves it out.
export async function inlineImages(workspace: Workspace): Promise<Workspace> {
  // A JSON copy: the workspace may be a Vue reactive proxy, which structuredClone refuses.
  const copy: Workspace = JSON.parse(JSON.stringify(workspace));
  for (const node of nodesWithAttachments(copy.tabs.map(tab => tab.tree))) {
    node.attachments = await Promise.all(node.attachments!.map(async attachment => {
      if (!isStoredImage(attachment)) return attachment;
      const response = await apiFetch(imagePath(attachment.sha256));
      // 401: the goals of a guest were deleted, and this is the copy in the browser.
      if (response.status === 404 || (inCloud && response.status === 401)) return attachment;
      if (!response.ok) throw new Error(`Could not read ${attachment.name} for the backup.`);
      return inlineImage(attachment, toBase64(new Uint8Array(await response.arrayBuffer())));
    }));
  }
  return copy;
}
