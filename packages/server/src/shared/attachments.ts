// Shared file rules for the browser, CLI, MCP, imports, and workspace validation.
import type { Attachment, AttachmentFormat } from './types.ts';

// Stored files live apart. Cloudflare stores at most 2 MB in one value. A goal is one value, and so is
// each version in its history.
export const MAX_GOAL_BYTES = 1.5 * 1024 * 1024;
// Largest whole workspace the browser sends or imports at once.
export const MAX_WORKSPACE_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
// Kept as an alias for older callers and tests; individual uploads are checked against GOAAL_MAX_FILE_MB.
export const MAX_IMAGE_BYTES = DEFAULT_MAX_FILE_BYTES;
// Text files up to this size stay inline inside the goal; larger text files go to file storage.
export const MAX_TEXT_BYTES = 256 * 1024;
// Upper sanity bound for stored attachment records in existing goals (in case GOAAL_MAX_FILE_MB is lowered later).
const MAX_RECORD_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENTS = 32;
const scripts: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'plaintext', ps1: 'powershell', bat: 'dos', cmd: 'dos',
  rb: 'ruby', pl: 'perl', lua: 'lua', php: 'php', r: 'r', go: 'go', rs: 'rust', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', swift: 'swift', kt: 'kotlin', sql: 'sql',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', css: 'css', html: 'xml', xml: 'xml',
  svg: 'xml', csv: 'plaintext', tsv: 'plaintext', log: 'plaintext', txt: 'plaintext',
};
const images: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const videos: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg' };
const audios: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/opus' };
const downloadMimes: Record<string, string> = {
  zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar', tgz: 'application/gzip',
  '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
// Empty string lets the browser file picker choose any file.
export const ATTACHMENT_ACCEPT = '';

// Binary files and large text files live in their own files, named by SHA-256; the workspace keeps only this record.
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
// Reads one property of a value that may not be an object, like value?.[key].
const field = (value: unknown, key: string): unknown => (value as Record<string, unknown> | null | undefined)?.[key];
export const isStoredFile = <T>(attachment: T): attachment is T & { sha256: string } => typeof field(attachment, 'sha256') === 'string';
export const isStoredImage = isStoredFile;
export const imagePath = (sha256: string): string => `/api/attachments/${sha256}`;

// The browser cache leaves out text bodies the server file already holds; the next sync restores them.
export const attachmentLoaded = (attachment: unknown): boolean => typeof field(attachment, 'content') === 'string' || isStoredFile(attachment);

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function attachmentFormat(name: unknown): AttachmentFormat {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\/\\\x00-\x1f\x7f]/.test(name)) throw new Error('Use a filename without folders or control characters.');
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (Object.hasOwn(images, extension)) return { kind: 'image', mime: images[extension]!, language: null, encoding: 'base64' };
  if (extension === 'md' || extension === 'markdown') return { kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8' };
  if (Object.hasOwn(scripts, extension)) return { kind: 'script', mime: 'text/plain', language: scripts[extension]!, encoding: 'utf8' };
  if (Object.hasOwn(videos, extension)) return { kind: 'video', mime: videos[extension]!, language: null, encoding: 'base64' };
  if (Object.hasOwn(audios, extension)) return { kind: 'audio', mime: audios[extension]!, language: null, encoding: 'base64' };
  if (extension === 'pdf') return { kind: 'pdf', mime: 'application/pdf', language: null, encoding: 'base64' };
  return { kind: 'file', mime: (Object.hasOwn(downloadMimes, extension) ? downloadMimes[extension]! : 'application/octet-stream'), language: null, encoding: 'base64' };
}

export function attachmentBytes(attachment: { encoding?: unknown; content?: string }, maxBytes = DEFAULT_MAX_FILE_BYTES): Uint8Array<ArrayBuffer> {
  if (attachment.encoding === 'utf8') return new TextEncoder().encode(attachment.content);
  if (attachment.encoding !== 'base64' || typeof attachment.content !== 'string' ||
      attachment.content.length > 4 * Math.ceil(maxBytes / 3) ||
      attachment.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.content)) {
    throw new Error(`Invalid base64 file data, or file exceeds ${formatBytes(maxBytes)}.`);
  }
  return Uint8Array.from(atob(attachment.content), character => character.charCodeAt(0));
}

export function imageMime(bytes: Uint8Array): string | null {
  return Object.values(images).find(mime => imageMatches(bytes, mime)) || null;
}

// Sniffs only safe media types that browsers can render inline without executing scripts.
// HTML, SVG, JavaScript, ZIP and unknown files return null and are served as download-only octet-stream.
export function safeMediaMime(bytes: Uint8Array): string | null {
  const image = imageMime(bytes);
  if (image) return image;
  const starts = (values: number[]) => bytes.length >= values.length && values.every((value, index) => bytes[index] === value);
  const ascii = (start: number, end: number) => bytes.length >= end ? String.fromCharCode(...bytes.slice(start, end)) : '';
  if (ascii(0, 5) === '%PDF-') return 'application/pdf';
  if (bytes.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(0, 3) === 'ID3' || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return 'audio/mpeg';
  return null;
}

function imageMatches(bytes: Uint8Array, mime: string): boolean {
  const starts = (values: number[]) => values.every((value, index) => bytes[index] === value);
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (mime === 'image/png') return bytes.length >= 24 && starts([137, 80, 78, 71, 13, 10, 26, 10]) && ascii(12, 16) === 'IHDR';
  if (mime === 'image/jpeg') return bytes.length >= 4 && starts([255, 216, 255]);
  if (mime === 'image/gif') return bytes.length >= 13 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6));
  return mime === 'image/webp' && bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
}

function cleanAddedBy(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  // Online it can have the ID of a person in front.
  if (typeof value !== 'string' || !value.trim() || value.replace(/^member\/[\w-]{1,64}\//, '').length > 300 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid addedBy value.');
  }
  return value.trim();
}

// The fields of a new attachment, as received from a caller and checked here.
export interface AttachmentInput {
  name?: unknown;
  content?: unknown;
  encoding?: unknown;
  id?: unknown;
  createdAt?: unknown;
  addedBy?: unknown;
}

export function createAttachment(
  { name, content, encoding = 'utf8', id = `attachment_${crypto.randomUUID()}`, createdAt = new Date().toISOString(), addedBy }: AttachmentInput,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
): Attachment {
  const format = attachmentFormat(name);
  if (typeof name !== 'string') throw new Error('Use a filename without folders or control characters.');
  const maxEncoded = format.encoding === 'base64' ? 4 * Math.ceil(maxFileBytes / 3) : maxFileBytes;
  if (typeof content !== 'string' || content.length > maxEncoded) throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
  if (encoding !== format.encoding) throw new Error(`${name} requires ${format.encoding} encoding.`);
  const bytes = attachmentBytes({ encoding, content }, maxFileBytes);
  if (bytes.length > maxFileBytes) throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
  if (format.kind === 'image' && !imageMatches(bytes, format.mime)) throw new Error('Image content does not match its filename.');
  if (format.encoding === 'utf8' && (content.includes('\0') || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) !== content)) {
    throw new Error('Scripts and Markdown must be valid UTF-8 text, without binary data.');
  }
  if (typeof id !== 'string' || !/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid attachment ID or date.');
  const by = cleanAddedBy(addedBy);
  return { id, name, ...format, content, size: bytes.length, createdAt, ...(by ? { addedBy: by } : {}) };
}

// Creates a stored-file record directly from raw bytes (already validated and saved to file storage).
export function createStoredAttachment(
  { name, bytes, sha256, id = `attachment_${crypto.randomUUID()}`, createdAt = new Date().toISOString(), addedBy }: {
    name: string; bytes: Uint8Array; sha256: string; id?: string; createdAt?: string; addedBy?: string;
  },
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
): Attachment {
  const format = attachmentFormat(name);
  if (bytes.length > maxFileBytes) throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
  if (format.kind === 'image' && !imageMatches(bytes, format.mime)) throw new Error('Image content does not match its filename.');
  if (!SHA256_PATTERN.test(sha256)) throw new Error('Invalid file hash.');
  if (!/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid attachment ID or date.');
  const by = cleanAddedBy(addedBy);
  return storedFile({ id, name, ...format, size: bytes.length, createdAt, ...(by ? { addedBy: by } : {}) }, sha256);
}

// Same key order everywhere, so merges and file writes see identical records.
export type ImageRecord = Omit<Attachment, 'content' | 'sha256'>;

export function storedFile({ id, name, kind, mime, language, encoding, size, createdAt, addedBy }: ImageRecord, sha256: string): Attachment {
  return { id, name, kind, mime, language, encoding, sha256, size, createdAt, ...(addedBy ? { addedBy } : {}) };
}
export const storedImage = storedFile;

// The inline form used by backups and by readers that expect inline content.
export function inlineFile({ sha256, size, createdAt, addedBy, ...rest }: Attachment, content: string): Attachment {
  return { ...rest, content, size, createdAt, ...(addedBy ? { addedBy } : {}) };
}
export const inlineImage = inlineFile;

function checkStoredFile(attachment: Record<string, unknown> & { sha256: string }, maxBytes: number): Attachment {
  const format = attachmentFormat(attachment.name);
  const { id, name, size, createdAt, addedBy } = attachment;
  const ceiling = Math.max(maxBytes, MAX_RECORD_BYTES);
  if (!SHA256_PATTERN.test(attachment.sha256) || typeof size !== 'number' || !Number.isSafeInteger(size) ||
      size < 0 || size > ceiling || typeof id !== 'string' || typeof name !== 'string' || typeof createdAt !== 'string' ||
      !/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid file record.');
  const by = cleanAddedBy(addedBy);
  return storedFile({ ...attachment, ...format, id, name, size, createdAt, ...(by ? { addedBy: by } : {}) }, attachment.sha256);
}

export function validAttachments(attachments: unknown, maxFileBytes = DEFAULT_MAX_FILE_BYTES): attachments is Attachment[] {
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) return false;
  const ids = new Set<unknown>();
  return attachments.every((value: unknown) => {
    try {
      if (!value || ids.has(field(value, 'id'))) return false;
      const attachment = value as Record<string, unknown>;
      const checked = isStoredFile(attachment) ? checkStoredFile(attachment, maxFileBytes) : createAttachment(attachment, maxFileBytes);
      if (Object.keys(attachment).length !== Object.keys(checked).length || Object.entries(checked).some(([key, checkedValue]) => attachment[key] !== checkedValue)) return false;
      ids.add(attachment.id);
      return true;
    } catch { return false; }
  });
}

// A file that came with a playbook has this in its ID. So an update knows it from one that someone added to the copy.
const FROM_PLAYBOOK = 'attachment_playbook_';
export const isPlaybookFile = ({ id }: Pick<Attachment, 'id'>): boolean => id.startsWith(FROM_PLAYBOOK);

export function cloneAttachments(attachments: unknown, maxFileBytes = DEFAULT_MAX_FILE_BYTES): Attachment[] | undefined {
  if (attachments === undefined) return undefined;
  if (!validAttachments(attachments, maxFileBytes)) throw new Error('Invalid imported attachments.');
  return attachments.map(attachment => ({ ...attachment, id: `${isPlaybookFile(attachment) ? FROM_PLAYBOOK : 'attachment_'}${crypto.randomUUID()}` }));
}

export const clonePlaybookFiles = (attachments: Attachment[], maxFileBytes = DEFAULT_MAX_FILE_BYTES): Attachment[] =>
  cloneAttachments(attachments, maxFileBytes)!.map(attachment => ({ ...attachment, id: `${FROM_PLAYBOOK}${crypto.randomUUID()}` }));

export function validateTreeAttachments(node: unknown, depth = 0, maxFileBytes = DEFAULT_MAX_FILE_BYTES): void {
  const tree = node as { attachments?: unknown; children?: unknown } | null | undefined;
  if (!tree || typeof tree !== 'object' || depth > 100 ||
      (tree.attachments !== undefined && !validAttachments(tree.attachments, maxFileBytes)) ||
      (tree.children !== undefined && !Array.isArray(tree.children))) throw new Error('Invalid imported attachments or task tree.');
  for (const child of (tree.children as unknown[] | undefined) || []) validateTreeAttachments(child, depth + 1, maxFileBytes);
}
