// Non-visual attachment logic for the web app: reading picked files into attachments
// (uploading binary and large text files to /api/attachments), inlining stored file bytes
// for backups, downloads, size/attribution labels, and safe preview HTML/URLs.
import { apiFetch, apiUrl, inCloud } from '../local-api.ts';
import {
  ATTACHMENT_ACCEPT,
  attachmentBytes,
  attachmentFormat,
  attachmentLoaded,
  createAttachment,
  createStoredAttachment,
  DEFAULT_MAX_FILE_BYTES,
  formatBytes,
  imagePath,
  inlineFile,
  isStoredFile,
  MAX_ATTACHMENTS,
  MAX_TEXT_BYTES,
  storedFile,
  validAttachments,
} from '../../../server/src/shared/attachments.ts';
import { parsePerson } from '../../../server/src/shared/task-people.ts';
import { names, personText } from './people-names.ts';
import { t } from '../i18n/index.ts';
import type { Attachment, GoalNode, Workspace } from '../../../server/src/shared/types.ts';

export { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, attachmentLoaded, validAttachments, isStoredFile, isStoredFile as isStoredImage, imagePath };

export const escapeHtml = (text: unknown): string => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[char]);

function kindLabel(file: Attachment): string {
  if (file.kind === 'script') return file.language || 'text';
  if (file.kind === 'pdf') return 'PDF';
  if (file.kind === 'file') {
    const dot = file.name.lastIndexOf('.');
    const ext = dot > 0 ? file.name.slice(dot + 1).toUpperCase() : '';
    return ext && ext.length <= 8 ? ext : 'file';
  }
  return file.kind;
}

// "python · 1.2 KB", "video · 4.5 MB", "PDF · 320.0 KB", "ZIP · 2.1 MB"
export const attachmentLabel = (file: Attachment): string => `${kindLabel(file)} · ${formatBytes(file.size)}`;

const OUTSIDE = 'member/unknown/';
export function attachmentAddedBy(file: Attachment): string | null {
  if (!file.addedBy) return null;
  // From someone who has the goal by a code. Only their own word says who they are.
  const by = file.addedBy.startsWith(OUTSIDE) ? file.addedBy.slice(OUTSIDE.length) : file.addedBy;
  const name = parsePerson(by) ? personText(by) : by;
  return by !== file.addedBy && names.me ? t('people.outside', { name }) : name;
}

// Online, a stored file needs the guest's token, which <img>/<video>/<audio>/<iframe> and links can't send.
async function cloudFile(sha256: string, mime: string): Promise<Blob> {
  const response = await apiFetch(imagePath(sha256), { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`File request failed (${response.status}).`);
  return new Blob([await response.arrayBuffer()], { type: mime });
}

export async function downloadAttachment(file: Attachment): Promise<void> {
  const isLink = isStoredFile(file) && !inCloud;
  const url = isLink ? apiUrl(imagePath(file.sha256!)) : URL.createObjectURL(isStoredFile(file)
    ? await cloudFile(file.sha256, 'application/octet-stream') : new Blob([attachmentBytes(file)], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  if (!isLink) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// An object URL (or local API path) for showing media attachments (image, video, audio, pdf).
export async function attachmentMediaUrl(file: Attachment): Promise<{ url: string; revoke: () => void }> {
  if (isStoredFile(file) && !inCloud) return { url: apiUrl(imagePath(file.sha256)), revoke: () => {} };
  const url = URL.createObjectURL(isStoredFile(file) ? await cloudFile(file.sha256, file.mime) : new Blob([attachmentBytes(file)], { type: file.mime }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
export const attachmentImageUrl = attachmentMediaUrl;

// What a preview dialog shows for an attachment. Throws 'Invalid attachment.' for a record
// that fails validation.
export type AttachmentPreview =
  | { kind: 'image'; file: Attachment; label: string }
  | { kind: 'video'; file: Attachment; label: string }
  | { kind: 'audio'; file: Attachment; label: string }
  | { kind: 'pdf'; file: Attachment; label: string }
  | { kind: 'file'; file: Attachment; label: string }
  | { kind: 'markdown'; file: Attachment; label: string; text: string; html: string }
  | { kind: 'script'; file: Attachment; label: string; text: string; html: string };

async function readTextContent(file: Attachment): Promise<string> {
  if (typeof file.content === 'string') return file.content;
  if (!isStoredFile(file)) throw new Error('File content is unavailable.');
  const response = await apiFetch(imagePath(file.sha256), { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Could not load ${file.name} (${response.status}).`);
  return response.text();
}

export async function attachmentPreview(value: Attachment): Promise<AttachmentPreview> {
  if (!validAttachments([value])) throw new Error('Invalid attachment.');
  const file = value;
  const label = attachmentLabel(file);
  if (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio' || file.kind === 'pdf' || file.kind === 'file') {
    return { kind: file.kind, file, label };
  }
  const text = await readTextContent(file);
  const { highlightCode, renderMarkdown } = await import('./rich-text.ts');
  if (file.kind === 'markdown') return { kind: 'markdown', file, label, text, html: renderMarkdown(text) };
  return { kind: 'script', file, label, text, html: highlightCode(text, file.language) };
}

export const IMAGE_DECODE_ERROR = 'This file could not be previewed. Download it to inspect the original file.';
export const UNLOADED_ATTACHMENT_NOTE = 'Opens after reconnecting to the file';
export const EMPTY_ATTACHMENTS_NOTE = 'Any file: images, Markdown, code, PDF, video, audio, ZIP';

export async function readAttachment(file: File): Promise<Attachment> {
  const maxFileBytes = DEFAULT_MAX_FILE_BYTES;
  const format = attachmentFormat(file.name);
  if (file.size > maxFileBytes) throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (format.encoding === 'utf8') {
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new Error('Scripts and Markdown must be valid UTF-8 text, without binary data.'); }
    if (content.includes('\0')) throw new Error('Scripts and Markdown must be valid UTF-8 text, without binary data.');
    if (bytes.length <= MAX_TEXT_BYTES) return createAttachment({ name: file.name, content, encoding: 'utf8' }, maxFileBytes);
  }
  const sha256 = await uploadFile(file.name, bytes);
  return createStoredAttachment({ name: file.name, bytes, sha256 }, maxFileBytes);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}

// Binary and large files are saved as their own files before the task records them.
async function uploadFile(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  let response;
  try {
    response = await apiFetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, signal: AbortSignal.timeout(60000) });
  } catch {
    throw new Error('Files are saved to Goaal storage. Reconnect, then try again.');
  }
  const result: { error?: string; sha256: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${name} could not be stored. ${result.error || `The server answered ${response.status}.`}`);
  return result.sha256;
}

function nodesWithAttachments(trees: GoalNode[]): GoalNode[] {
  const found: GoalNode[] = [];
  const walk = (node: GoalNode): void => { if (node.attachments) found.push(node); (node.children || []).forEach(walk); };
  trees.forEach(walk);
  return found;
}

// Stores binary and large text files of imported goals, and leaves only their records in the goals.
export async function storeImages(trees: GoalNode[]): Promise<string[]> {
  const missing: string[] = [];
  for (const node of nodesWithAttachments(trees)) {
    const kept = await Promise.all(node.attachments!.map(async attachment => {
      if (!isStoredFile(attachment)) {
        if (attachment.encoding !== 'base64' && attachment.size <= MAX_TEXT_BYTES) return attachment;
        return storedFile(attachment, await uploadFile(attachment.name, attachmentBytes(attachment, Math.max(attachment.size, 100 * 1024 * 1024))));
      }
      const response = await apiFetch(imagePath(attachment.sha256), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (response.status === 404) { missing.push(attachment.name); return null; }
      if (!response.ok) throw new Error(`Could not check ${attachment.name} (${response.status}).`);
      return attachment;
    }));
    node.attachments = kept.filter(attachment => attachment !== null);
  }
  return missing;
}

// Backups carry file bytes inline so they can be imported on another machine.
// A missing file keeps its record, so one lost file never blocks a backup. The file with one goal leaves it out.
export async function inlineImages(workspace: Workspace): Promise<Workspace> {
  // A JSON copy: the workspace may be a Vue reactive proxy, which structuredClone refuses.
  const copy: Workspace = JSON.parse(JSON.stringify(workspace));
  for (const node of nodesWithAttachments(copy.tabs.map(tab => tab.tree))) {
    node.attachments = await Promise.all(node.attachments!.map(async attachment => {
      if (!isStoredFile(attachment)) return attachment;
      const response = await apiFetch(imagePath(attachment.sha256));
      // 401: the goals of a guest were deleted, and this is the copy in the browser.
      if (response.status === 404 || (inCloud && response.status === 401)) return attachment;
      if (!response.ok) throw new Error(`Could not read ${attachment.name} for the backup.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const content = attachment.encoding === 'utf8'
        ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        : toBase64(bytes);
      return inlineFile(attachment, content);
    }));
  }
  return copy;
}
