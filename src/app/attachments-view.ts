// Non-visual attachment logic for the web app, moved from the legacy src/attachment-ui.ts:
// reading picked files into attachments (uploading images to /api/attachments), inlining
// image bytes for backups, downloads, size labels, and SAFE HTML for previews:
//
//   renderMarkdown(text)          -> sanitized HTML (marked + DOMPurify, same allow-list as
//                                    before; links open in a new tab with noopener; task-list
//                                    inputs become disabled checkboxes; fenced code highlighted).
//   highlightCode(text, language) -> HTML for a <code class="hljs"> element: highlight.js output
//                                    for a known language, otherwise the escaped text.
//
// Both results may be bound with v-html. Never v-html any other attachment, note or title text.
import { apiFetch, apiUrl } from '../local-api.ts';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { attachmentFormat, attachmentBytes, createAttachment, imagePath, inlineImage, isStoredImage, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, storedImage, validAttachments, attachmentLoaded, ATTACHMENT_ACCEPT } from '../attachments.ts';
import type { Attachment, GoalNode, Workspace } from '../types.ts';
import '../attachments.css';

export { ATTACHMENT_ACCEPT, MAX_ATTACHMENTS, attachmentLoaded, validAttachments, isStoredImage, imagePath };

export const escapeHtml = (text: unknown): string => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[char]);

const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Remote images stay explicit links; attached images have their own local preview.
    image: ({ href, text }) => `<a href="${escapeHtml(href)}">Image: ${escapeHtml(text || href)}</a>`,
  },
});

// "script-language · 1.2 KB", "image · 300 B", "markdown · 4.0 KB"
export const attachmentLabel = (file: Attachment): string => `${file.kind === 'script' ? file.language : file.kind} · ${file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KB`}`;

export function downloadAttachment(file: Attachment): void {
  const url = isStoredImage(file) ? apiUrl(imagePath(file.sha256)) : URL.createObjectURL(new Blob([attachmentBytes(file)], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  if (!isStoredImage(file)) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Highlighted HTML for code text. Safe for v-html: highlight.js escapes the source, and
// unknown languages fall back to the escaped text. Put the result in <code class="hljs">.
export function highlightCode(text: string, language: string | null | undefined): string {
  if (language && hljs.getLanguage(language)) return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  return escapeHtml(text);
}

// Sanitized HTML for a Markdown attachment's content. Safe for v-html inside an element with
// class "attachment-markdown".
export function renderMarkdown(content: string): string {
  // Without async extensions, parse returns a string.
  const clean = DOMPurify.sanitize(markdown.parse(content.replace(/^﻿/, '')) as string, {
    ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'title', 'class', 'align', 'start', 'type', 'checked', 'disabled'],
  });
  // Post-process in a detached template, exactly as the legacy preview did on its live element.
  const body = document.createElement('template');
  body.innerHTML = clean;
  body.content.querySelectorAll('a').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
  body.content.querySelectorAll('input').forEach(input => { input.type = 'checkbox'; input.disabled = true; });
  body.content.querySelectorAll('pre code').forEach(code => {
    const language = [...code.classList].find(name => name.startsWith('language-'))?.slice(9);
    // An element's textContent is never null.
    if (language && hljs.getLanguage(language)) code.innerHTML = hljs.highlight(code.textContent!, { language, ignoreIllegals: true }).value;
    code.classList.add('hljs');
  });
  return body.innerHTML;
}

// An object URL for showing an image attachment, and how to release it. Stored images use
// their /api/attachments/<sha256> path (nothing to release).
export function attachmentImageUrl(file: Attachment): { url: string; revoke: () => void } {
  if (isStoredImage(file)) return { url: apiUrl(imagePath(file.sha256)), revoke: () => {} };
  const url = URL.createObjectURL(new Blob([attachmentBytes(file)], { type: file.mime }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

// What a preview dialog shows for an attachment. Throws 'Invalid attachment.' for a record
// that fails validation (as the legacy previewAttachment did).
export type AttachmentPreview =
  | { kind: 'image'; file: Attachment; label: string }
  | { kind: 'markdown'; file: Attachment; label: string; html: string }
  | { kind: 'script'; file: Attachment; label: string; html: string };

export function attachmentPreview(value: Attachment): AttachmentPreview {
  if (!validAttachments([value])) throw new Error('Invalid attachment.');
  const file = value;
  const label = attachmentLabel(file);
  if (file.kind === 'image') return { kind: 'image', file, label };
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
    throw new Error('Images are saved to the Goaal file. Reconnect, then attach the image again.');
  }
  const result: { error?: string; sha256: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Image upload failed (${response.status}).`);
  return result.sha256;
}

// Backups carry image bytes inline so they can be imported on another machine.
// A missing image file keeps its record, so one lost file never blocks a backup.
export async function inlineImages(workspace: Workspace): Promise<Workspace> {
  // A JSON copy: the workspace may be a Vue reactive proxy, which structuredClone refuses.
  const copy: Workspace = JSON.parse(JSON.stringify(workspace));
  const lists: GoalNode[] = [];
  const walk = (node: GoalNode): void => { if (node.attachments) lists.push(node); (node.children || []).forEach(walk); };
  copy.tabs.forEach(tab => walk(tab.tree));
  for (const node of lists) {
    // Only nodes with attachments were collected.
    node.attachments = await Promise.all(node.attachments!.map(async attachment => {
      if (!isStoredImage(attachment)) return attachment;
      const response = await apiFetch(imagePath(attachment.sha256));
      if (response.status === 404) return attachment;
      if (!response.ok) throw new Error(`Could not read ${attachment.name} for the backup.`);
      return inlineImage(attachment, toBase64(new Uint8Array(await response.arrayBuffer())));
    }));
  }
  return copy;
}
