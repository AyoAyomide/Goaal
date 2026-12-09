import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { ATTACHMENT_ACCEPT, attachmentFormat, attachmentLoaded, attachmentBytes, createAttachment, imagePath, inlineImage, isStoredImage, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, storedImage, validAttachments } from './attachments.js';
import './attachments.css';

const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Remote images stay explicit links; attached images have their own local preview.
    image: ({ href, text }) => `<a href="${escapeHtml(href)}">Image: ${escapeHtml(text || href)}</a>`,
  },
});
const label = file => `${file.kind === 'script' ? file.language : file.kind} · ${file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KB`}`;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, onClick) {
  const node = element('button', 'attachment-button', text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function downloadAttachment(file) {
  const url = isStoredImage(file) ? imagePath(file.sha256) : URL.createObjectURL(new Blob([attachmentBytes(file)], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  if (!isStoredImage(file)) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function highlight(code, language) {
  if (language && hljs.getLanguage(language)) code.innerHTML = hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value;
  code.classList.add('hljs');
}

export function previewAttachment(value) {
  if (!validAttachments([value])) throw new Error('Invalid attachment.');
  const file = value;
  const dialog = element('dialog', 'attachment-dialog');
  dialog.setAttribute('aria-label', `Preview ${file.name}`);
  const header = element('header', 'attachment-dialog-header');
  const title = element('div', 'attachment-heading');
  title.append(element('h2', '', file.name), element('p', 'attachment-meta', label(file)));
  header.append(title, button('Download', () => downloadAttachment(file)), button('Close preview', () => dialog.close()));
  const body = element('div', 'attachment-preview');
  let imageUrl;
  if (file.kind === 'image') {
    const image = element('img', 'attachment-image');
    image.alt = file.name;
    if (isStoredImage(file)) image.src = imagePath(file.sha256);
    else image.src = imageUrl = URL.createObjectURL(new Blob([attachmentBytes(file)], { type: file.mime }));
    image.addEventListener('error', () => body.replaceChildren(element('p', '', 'This image could not be decoded. Download it to inspect the original file.')));
    body.append(image);
  } else if (file.kind === 'markdown') {
    body.classList.add('attachment-markdown');
    body.innerHTML = DOMPurify.sanitize(markdown.parse(file.content.replace(/^\uFEFF/, '')), {
      ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
      ALLOWED_ATTR: ['href', 'title', 'class', 'align', 'start', 'type', 'checked', 'disabled'],
    });
    body.querySelectorAll('a').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
    body.querySelectorAll('input').forEach(input => { input.type = 'checkbox'; input.disabled = true; });
    body.querySelectorAll('pre code').forEach(code => highlight(code, [...code.classList].find(name => name.startsWith('language-'))?.slice(9)));
  } else {
    const code = element('code', '', file.content);
    highlight(code, file.language);
    const pre = element('pre', 'attachment-code');
    pre.append(code);
    body.append(pre);
  }
  dialog.append(header, body);
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  const opener = document.activeElement;
  dialog.addEventListener('close', () => {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}

async function readAttachment(file) {
  const format = attachmentFormat(file.name);
  if (file.size > (format.kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; scripts and Markdown: 256 KB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const content = format.encoding === 'base64' ? toBase64(bytes) : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const attachment = createAttachment({ name: file.name, content, encoding: format.encoding });
  return format.kind === 'image' ? storedImage(attachment, await uploadImage(bytes)) : attachment;
}

function toBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}

// Images are saved as their own files before the task records them.
async function uploadImage(bytes) {
  let response;
  try {
    response = await fetch('/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error('Images are saved to the Goaal file. Reconnect, then attach the image again.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Image upload failed (${response.status}).`);
  return result.sha256;
}

// Backups carry image bytes inline so they can be imported on another machine.
// A missing image file keeps its record, so one lost file never blocks a backup.
export async function inlineImages(workspace) {
  const copy = structuredClone(workspace);
  const lists = [];
  const walk = node => { if (node.attachments) lists.push(node); (node.children || []).forEach(walk); };
  copy.tabs.forEach(tab => walk(tab.tree));
  for (const node of lists) {
    node.attachments = await Promise.all(node.attachments.map(async attachment => {
      if (!isStoredImage(attachment)) return attachment;
      const response = await fetch(imagePath(attachment.sha256));
      if (response.status === 404) return attachment;
      if (!response.ok) throw new Error(`Could not read ${attachment.name} for the backup.`);
      return inlineImage(attachment, toBase64(new Uint8Array(await response.arrayBuffer())));
    }));
  }
  return copy;
}

function unloadedRow(value, remove, notify) {
  const row = element('div', 'attachment-row');
  row.dataset.attachmentId = value.id;
  const info = element('div', 'attachment-heading');
  info.append(element('span', 'attachment-name', String(value.name)), element('span', 'attachment-meta', 'Opens after reconnecting to the file'));
  const removeButton = button('Remove', () => {
    try { remove(); } catch (error) { notify(error.message); }
  });
  removeButton.setAttribute('aria-label', `Remove ${value.name}`);
  row.append(info, removeButton);
  return row;
}

export function bindAttachments(panel, { getNode, commit, notify }) {
  const section = element('section', 'attachment-section');
  section.setAttribute('aria-label', 'Attachments');
  const header = element('div', 'attachment-section-header');
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = ATTACHMENT_ACCEPT;
  input.hidden = true;
  input.setAttribute('aria-label', 'Attach files');
  const add = button('Attach files', () => input.click());
  header.append(element('h3', '', 'Attachments'), add);
  const node = getNode();
  section.append(header, input);
  if (!node?.attachments?.length) section.append(element('p', 'attachment-meta', 'Scripts, images, and Markdown'));
  for (const value of node?.attachments || []) {
    if (!attachmentLoaded(value)) {
      section.append(unloadedRow(value, () => commit((getNode()?.attachments || []).filter(item => item.id !== value.id)), notify));
      continue;
    }
    if (!validAttachments([value])) continue;
    const file = value;
    const row = element('div', 'attachment-row');
    row.dataset.attachmentId = file.id;
    const info = element('div', 'attachment-heading');
    const preview = button(file.name, () => previewAttachment(file));
    preview.className = 'attachment-name';
    preview.setAttribute('aria-label', `Preview ${file.name}`);
    info.append(preview, element('span', 'attachment-meta', label(file)));
    const download = button('Save', () => downloadAttachment(file));
    download.setAttribute('aria-label', `Download ${file.name}`);
    const remove = button('Remove', () => {
      try { commit((getNode()?.attachments || []).filter(item => item.id !== file.id)); }
      catch (error) { notify(error.message); }
    });
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    row.append(info, download, remove);
    section.append(row);
  }
  input.addEventListener('change', async () => {
    const files = [...input.files];
    if (!files.length) return;
    add.disabled = true;
    add.textContent = 'Attaching…';
    try {
      if (files.length + (getNode()?.attachments?.length || 0) > MAX_ATTACHMENTS) throw new Error(`Up to ${MAX_ATTACHMENTS} attachments per task or goal.`);
      const attachments = await Promise.all(files.map(readAttachment));
      const current = getNode();
      if (!current) throw new Error('This task or goal no longer exists.');
      if ((current.attachments?.length || 0) + attachments.length > MAX_ATTACHMENTS) throw new Error(`Up to ${MAX_ATTACHMENTS} attachments per task or goal.`);
      commit([...(current.attachments || []), ...attachments]);
      notify(`${files.length === 1 ? 'File' : 'Files'} attached`);
    } catch (error) { notify(error.message); }
    finally { input.value = ''; add.disabled = false; add.textContent = 'Attach files'; }
  });
  panel.querySelector('[data-node-title-input]').after(section);
}
