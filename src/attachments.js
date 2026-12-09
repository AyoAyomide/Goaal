// Shared file rules for the browser, CLI, MCP, imports, and workspace validation.
export const MAX_WORKSPACE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_TEXT_BYTES = 256 * 1024;
export const MAX_ATTACHMENTS = 32;
const scripts = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'plaintext', ps1: 'powershell', bat: 'dos', cmd: 'dos',
  rb: 'ruby', pl: 'perl', lua: 'lua', php: 'php', r: 'r', go: 'go', rs: 'rust', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', swift: 'swift', kt: 'kotlin', sql: 'sql',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', css: 'css', html: 'xml', xml: 'xml', txt: 'plaintext',
};
const images = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const ATTACHMENT_ACCEPT = [...Object.keys(scripts), ...Object.keys(images), 'md', 'markdown'].map(ext => `.${ext}`).join(',');

// Images live in their own files, named by SHA-256; the workspace keeps only this record.
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
export const isStoredImage = attachment => typeof attachment?.sha256 === 'string';
export const imagePath = sha256 => `/api/attachments/${sha256}`;

// The browser cache leaves out text bodies the server file already holds; the next sync restores them.
export const attachmentLoaded = attachment => typeof attachment?.content === 'string' || isStoredImage(attachment);

export function attachmentFormat(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\/\\\x00-\x1f\x7f]/.test(name)) throw new Error('Use a filename without folders or control characters.');
  const extension = name.split('.').at(-1).toLowerCase();
  if (images[extension]) return { kind: 'image', mime: images[extension], language: null, encoding: 'base64' };
  if (['md', 'markdown'].includes(extension)) return { kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8' };
  if (Object.hasOwn(scripts, extension)) return { kind: 'script', mime: 'text/plain', language: scripts[extension], encoding: 'utf8' };
  throw new Error('Unsupported file. Choose a script/text file, Markdown, or a PNG, JPEG, GIF, or WebP image.');
}

export function attachmentBytes(attachment) {
  if (attachment.encoding === 'utf8') return new TextEncoder().encode(attachment.content);
  if (attachment.encoding !== 'base64' || typeof attachment.content !== 'string' ||
      attachment.content.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) ||
      attachment.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.content)) {
    throw new Error('Invalid base64 image data, or image exceeds 1 MB.');
  }
  return Uint8Array.from(atob(attachment.content), character => character.charCodeAt(0));
}

export function imageMime(bytes) {
  return Object.values(images).find(mime => imageMatches(bytes, mime)) || null;
}

function imageMatches(bytes, mime) {
  const starts = values => values.every((value, index) => bytes[index] === value);
  const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end));
  if (mime === 'image/png') return bytes.length >= 24 && starts([137, 80, 78, 71, 13, 10, 26, 10]) && ascii(12, 16) === 'IHDR';
  if (mime === 'image/jpeg') return bytes.length >= 4 && starts([255, 216, 255]);
  if (mime === 'image/gif') return bytes.length >= 13 && ['GIF87a', 'GIF89a'].includes(ascii(0, 6));
  return mime === 'image/webp' && bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
}

export function createAttachment({ name, content, encoding = 'utf8', id = `attachment_${crypto.randomUUID()}`, createdAt = new Date().toISOString() }) {
  const format = attachmentFormat(name);
  if (typeof content !== 'string' || content.length > (format.kind === 'image' ? 4 * Math.ceil(MAX_IMAGE_BYTES / 3) : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  if (encoding !== format.encoding) throw new Error(`${name} requires ${format.encoding} encoding.`);
  const bytes = attachmentBytes({ encoding, content });
  if (bytes.length > (format.kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  if (format.kind === 'image' && !imageMatches(bytes, format.mime)) throw new Error('Image content does not match its filename.');
  if (format.kind !== 'image' && (content.includes('\0') || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) !== content)) throw new Error('Scripts and Markdown must be valid UTF-8 text, without binary data.');
  if (!/^attachment_[A-Za-z0-9_-]{1,100}$/.test(id) || !Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid attachment ID or date.');
  return { id, name, ...format, content, size: bytes.length, createdAt };
}

// Same key order everywhere, so merges and file writes see identical records.
export function storedImage({ id, name, kind, mime, language, encoding, size, createdAt }, sha256) {
  return { id, name, kind, mime, language, encoding, sha256, size, createdAt };
}

// The inline form used by backups and by readers that expect base64 content.
export function inlineImage({ sha256, size, createdAt, ...rest }, content) {
  return { ...rest, content, size, createdAt };
}

function checkStoredImage(attachment) {
  const format = attachmentFormat(attachment.name);
  if (format.kind !== 'image' || !SHA256_PATTERN.test(attachment.sha256) || !Number.isSafeInteger(attachment.size) ||
      attachment.size < 1 || attachment.size > MAX_IMAGE_BYTES ||
      !/^attachment_[A-Za-z0-9_-]{1,100}$/.test(attachment.id) || !Number.isFinite(Date.parse(attachment.createdAt))) throw new Error('Invalid image record.');
  return storedImage({ ...attachment, ...format }, attachment.sha256);
}

export function validAttachments(attachments) {
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) return false;
  const ids = new Set();
  return attachments.every(attachment => {
    try {
      if (!attachment || ids.has(attachment.id)) return false;
      const checked = isStoredImage(attachment) ? checkStoredImage(attachment) : createAttachment(attachment);
      if (Object.keys(attachment).length !== Object.keys(checked).length || Object.keys(checked).some(key => attachment[key] !== checked[key])) return false;
      ids.add(attachment.id);
      return true;
    } catch { return false; }
  });
}

export function cloneAttachments(attachments) {
  if (attachments === undefined) return undefined;
  if (!validAttachments(attachments)) throw new Error('Invalid imported attachments.');
  return attachments.map(attachment => ({ ...attachment, id: `attachment_${crypto.randomUUID()}` }));
}

export function validateTreeAttachments(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 100 ||
      (node.attachments !== undefined && !validAttachments(node.attachments)) ||
      (node.children !== undefined && !Array.isArray(node.children))) throw new Error('Invalid imported attachments or task tree.');
  for (const child of node.children || []) validateTreeAttachments(child, depth + 1);
}
