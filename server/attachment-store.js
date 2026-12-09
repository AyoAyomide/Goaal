import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { attachmentBytes, imageMime, inlineImage, isStoredImage, MAX_IMAGE_BYTES, SHA256_PATTERN, storedImage } from '../src/attachments.js';

// An upload is saved before the workspace that references it, so unreferenced files are kept this long.
const UNUSED_GRACE_MS = 24 * 60 * 60 * 1000;

function eachAttachmentList(workspace, visit) {
  const walk = node => {
    if (node.attachments) visit(node);
    (node.children || []).forEach(walk);
  };
  (workspace?.tabs || []).forEach(tab => walk(tab.tree));
}

// Images are stored once per content in <data>/attachments/<sha256>, so copies share a file.
export function createAttachmentStore(dataDirectory) {
  const directory = join(dataDirectory, 'attachments');
  const path = sha256 => {
    if (!SHA256_PATTERN.test(sha256)) throw new Error('Invalid image ID.');
    return join(directory, sha256);
  };

  async function save(bytes) {
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Image is too large (1 MB maximum).');
    if (!imageMime(bytes)) throw new Error('Unsupported image. Use PNG, JPEG, GIF, or WebP.');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = path(sha256);
    await mkdir(directory, { recursive: true });
    try {
      // Refresh the time so a re-upload of a file awaiting cleanup is kept.
      const now = new Date();
      await utimes(file, now, now);
      return sha256;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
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

  async function read(sha256) {
    try { return await readFile(path(sha256)); }
    catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('Image file is missing from the attachments folder.'), { code: 'ENOENT' });
      throw error;
    }
  }

  async function inline(attachment) {
    return isStoredImage(attachment) ? inlineImage(attachment, (await read(attachment.sha256)).toString('base64')) : attachment;
  }

  return {
    directory,
    save,
    read,
    // Moves inline base64 images (older files, CLI/MCP, imports) out to files.
    async externalize(workspace) {
      const lists = [];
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
    async inlineWorkspace(workspace) {
      const copy = structuredClone(workspace);
      const lists = [];
      eachAttachmentList(copy, node => lists.push(node));
      for (const node of lists) {
        node.attachments = await Promise.all(node.attachments.map(item => inline(item).catch(error => {
          if (error.code === 'ENOENT') return item;
          throw error;
        })));
      }
      return copy;
    },
    async sweep(workspace) {
      const used = new Set();
      eachAttachmentList(workspace, node => node.attachments.forEach(item => isStoredImage(item) && used.add(item.sha256)));
      let names;
      try { names = await readdir(directory); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      const cutoff = Date.now() - UNUSED_GRACE_MS;
      await Promise.all(names.filter(name => SHA256_PATTERN.test(name) && !used.has(name)).map(async name => {
        const file = join(directory, name);
        if ((await stat(file)).mtimeMs < cutoff) await unlink(file);
      }));
    },
  };
}
