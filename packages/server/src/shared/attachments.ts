// Shared file rules for the browser, CLI, MCP, imports, and workspace validation.
import type { Attachment, AttachmentFormat } from './types.ts';

// Images are stored apart. Cloudflare stores at most 2 MB in one value. A goal is one value, and so is
// each version in its history.
export const MAX_GOAL_BYTES = 1.5 * 1024 * 1024;
// Largest whole workspace the browser sends or imports at once.
export const MAX_WORKSPACE_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_TEXT_BYTES = 256 * 1024;
export const MAX_ATTACHMENTS = 32;
const scripts: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'plaintext', ps1: 'powershell', bat: 'dos', cmd: 'dos',
  rb: 'ruby', pl: 'perl', lua: 'lua', php: 'php', r: 'r', go: 'go', rs: 'rust', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', swift: 'swift', kt: 'kotlin', sql: 'sql',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', css: 'css', html: 'xml', xml: 'xml', txt: 'plaintext',
};
const images: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const ATTACHMENT_ACCEPT = [...Object.keys(scripts), ...Object.keys(images), 'md', 'markdown'].map(ext => `.${ext}`).join(',');

// Images live in their own files, named by SHA-256; the workspace keeps only this record.
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
// Reads one property of a value that may not be an object, like value?.[key].
const field = (value: unknown, key: string): unknown => (value as Record<string, unknown> | null | undefined)?.[key];
export const isStoredImage = <T>(attachment: T): attachment is T & { sha256: string } => typeof field(attachment, 'sha256') === 'string';
export const imagePath = (sha256: string): string => `/api/attachments/${sha256}`;

// The browser cache leaves out text bodies the server file already holds; the next sync restores them.
export const attachmentLoaded = (attachment: unknown): boolean => typeof field(attachment, 'content') === 'string' || isStoredImage(attachment);

export function attachmentFormat(name: unknown): AttachmentFormat {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\/\\\x00-\x1f\x7f]/.test(name)) throw new Error('Use a filename without folders or control characters.');
  const extension = name.split('.').at(-1)!.toLowerCase();
  if (images[extension]) return { kind: 'image', mime: images[extension], language: null, encoding: 'base64' };
  if (['md', 'markdown'].includes(extension)) return { kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8' };
  if (Object.hasOwn(scripts, extension)) return { kind: 'script', mime: 'text/plain', language: scripts[extension], encoding: 'utf8' };
  throw new Error('Unsupported file. Choose a script/text file, Markdown, or a PNG, JPEG, GIF, or WebP image.');
}

export function attachmentBytes(attachment: { encoding?: unknown; content?: string }): Uint8Array<ArrayBuffer> {
  if (attachment.encoding === 'utf8') return new TextEncoder().encode(attachment.content);
  if (attachment.encoding !== 'base64' || typeof attachment.content !== 'string' ||
      attachment.content.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) ||
      attachment.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.content)) {
    throw new Error('Invalid base64 image data, or image exceeds 1 MB.');
  }
  return Uint8Array.from(atob(attachment.content), character => character.charCodeAt(0));
}

export function imageMime(bytes: Uint8Array): string | null {
  return Object.values(images).find(mime => imageMatches(bytes, mime)) || null;
}

function imageMatches(bytes: Uint8Array, mime: string): boolean {
  const starts = (values: number[]) => values.every((value, index) => bytes[index] === value);
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (mime === 'image/png') return bytes.length >= 24 && starts([137, 80, 78, 71, 13, 10, 26, 10]) && ascii(12, 16) === 'IHDR';
  if (mime === 'image/jpeg') return bytes.length >= 4 && starts([255, 216, 255]);
  if (mime === 'image/gif') return bytes.length >= 13 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6));
  return mime === 'image/webp' && bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
}

// The fields of a new attachment, as received from a caller and checked here.
export interface AttachmentInput {
  name?: unknown;
  content?: unknown;
  encoding?: unknown;
  id?: unknown;
  createdAt?: unknown;
}

export function createAttachment({ name, content, encoding = 'utf8', id = `attachment_${crypto.randomUUID()}`, createdAt = new Date().toISOString() }: AttachmentInput): Attachment {
  const format = attachmentFormat(name);
  // attachmentFormat has already rejected anything but a string.
  if (typeof name !== 'string') throw new Error('Use a filename without folders or control characters.');
  if (typeof content !== 'string' || content.length > (format.kind === 'image' ? 4 * Math.ceil(MAX_IMAGE_BYTES / 3) : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  if (encoding !== format.encoding) throw new Error(`${name} requires ${format.encoding} encoding.`);
  const bytes = attachmentBytes({ encoding, content });
  if (bytes.length > (format.kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  if (format.kind === 'image' && !imageMatches(bytes, format.mime)) throw new Error('Image content does not match its filename.');
  if (format.kind !== 'image' && (content.includes('\0') || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) !== content)) throw new Error('Scripts and Markdown must be valid UTF-8 text, without binary data.');
  if (typeof id !== 'string' || !/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid attachment ID or date.');
  return { id, name, ...format, content, size: bytes.length, createdAt };
}

// Same key order everywhere, so merges and file writes see identical records.
export type ImageRecord = Omit<Attachment, 'content' | 'sha256'>;

export function storedImage({ id, name, kind, mime, language, encoding, size, createdAt }: ImageRecord, sha256: string): Attachment {
  return { id, name, kind, mime, language, encoding, sha256, size, createdAt };
}

// The inline form used by backups and by readers that expect base64 content.
export function inlineImage({ sha256, size, createdAt, ...rest }: Attachment, content: string): Attachment {
  return { ...rest, content, size, createdAt };
}

function checkStoredImage(attachment: Record<string, unknown> & { sha256: string }): Attachment {
  const format = attachmentFormat(attachment.name);
  const { id, name, size, createdAt } = attachment;
  if (format.kind !== 'image' || !SHA256_PATTERN.test(attachment.sha256) || typeof size !== 'number' || !Number.isSafeInteger(size) ||
      size < 1 || size > MAX_IMAGE_BYTES || typeof id !== 'string' || typeof name !== 'string' || typeof createdAt !== 'string' ||
      !/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid image record.');
  return storedImage({ ...attachment, ...format, id, name, size, createdAt }, attachment.sha256);
}

export function validAttachments(attachments: unknown): attachments is Attachment[] {
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) return false;
  const ids = new Set<unknown>();
  return attachments.every((value: unknown) => {
    try {
      if (!value || ids.has(field(value, 'id'))) return false;
      const attachment = value as Record<string, unknown>;
      const checked = isStoredImage(attachment) ? checkStoredImage(attachment) : createAttachment(attachment);
      if (Object.keys(attachment).length !== Object.keys(checked).length || Object.entries(checked).some(([key, checkedValue]) => attachment[key] !== checkedValue)) return false;
      ids.add(attachment.id);
      return true;
    } catch { return false; }
  });
}

export function cloneAttachments(attachments: unknown): Attachment[] | undefined {
  if (attachments === undefined) return undefined;
  if (!validAttachments(attachments)) throw new Error('Invalid imported attachments.');
  return attachments.map(attachment => ({ ...attachment, id: `attachment_${crypto.randomUUID()}` }));
}

export function validateTreeAttachments(node: unknown, depth = 0): void {
  const tree = node as { attachments?: unknown; children?: unknown } | null | undefined;
  if (!tree || typeof tree !== 'object' || depth > 100 ||
      (tree.attachments !== undefined && !validAttachments(tree.attachments)) ||
      (tree.children !== undefined && !Array.isArray(tree.children))) throw new Error('Invalid imported attachments or task tree.');
  for (const child of (tree.children as unknown[] | undefined) || []) validateTreeAttachments(child, depth + 1);
}
