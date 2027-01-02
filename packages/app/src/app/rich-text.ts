// Safe HTML for attachment previews. Loaded on demand: marked, DOMPurify and highlight.js
// are most of the web app's size and are only needed once a preview opens.
//
//   renderMarkdown(text)          -> sanitized HTML (marked + DOMPurify; links open in a new
//                                    tab with noopener; task-list inputs become disabled
//                                    checkboxes; fenced code highlighted).
//   renderNotes(text, resolve?)   -> the same for a task's notes, with checkboxes to tick and,
//                                    given resolve, task links ([text](#gl_kfm12)) as buttons.
//   highlightCode(text, language) -> HTML for a <code class="hljs"> element: highlight.js output
//                                    for a known language, otherwise the escaped text.
//
// Both results may be bound with v-html. Never v-html any other attachment, note or title text.
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { mapChecks } from '../../../server/src/shared/task-notes.ts';
import { escapeHtml } from './attachments-view.ts';
import { taskLinkTarget } from '../../../server/src/shared/task-links.ts';
import type { LinkedTask } from '../../../server/src/shared/task-links.ts';

const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Remote images stay explicit links; attached images have their own local preview.
    image: ({ href, text }) => `<a href="${escapeHtml(href)}">Image: ${escapeHtml(text || href)}</a>`,
    // A task link ([text](#gl_kfm12)) loses its href, so it never navigates; renderNotes turns it
    // into a button. Any other #anchor stays a normal link.
    link(token) {
      const target = taskLinkTarget(token.href);
      if (target === null) return false;
      return `<a data-task-link="${escapeHtml(target)}">${this.parser.parseInline(token.tokens)}</a>`;
    },
  },
});

const HIGHLIGHT_SANITIZE = { ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'], ALLOW_DATA_ATTR: false };

// Highlighted HTML for code text. Safe for v-html: highlight.js output is sanitized by DOMPurify,
// and unknown languages fall back to the escaped text. Put the result in <code class="hljs">.
export function highlightCode(text: string, language: string | null | undefined): string {
  if (language && hljs.getLanguage(language)) {
    return DOMPurify.sanitize(hljs.highlight(text, { language, ignoreIllegals: true }).value, HIGHLIGHT_SANITIZE);
  }
  return escapeHtml(text);
}

// Sanitized HTML for a Markdown attachment's content. Safe for v-html inside an element with
// class "attachment-markdown".
export function renderMarkdown(content: string, { breaks = false } = {}): string {
  // Without async extensions, parse returns a string.
  const clean = DOMPurify.sanitize(markdown.parse(content.replace(/^﻿/, ''), { breaks }) as string, {
    ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'title', 'class', 'align', 'start', 'type', 'checked', 'disabled', 'data-task-link'],
    ALLOW_DATA_ATTR: false,
  });
  // Post-process in a detached template, exactly as the legacy preview did on its live element.
  const body = document.createElement('template');
  body.innerHTML = clean;
  body.content.querySelectorAll<HTMLAnchorElement>('a:not([data-task-link])').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
  body.content.querySelectorAll('input').forEach(input => { input.type = 'checkbox'; input.disabled = true; });
  body.content.querySelectorAll('pre code').forEach(code => {
    const language = [...code.classList].find(name => name.startsWith('language-'))?.slice(9);
    // An element's textContent is never null.
    if (language && hljs.getLanguage(language)) code.innerHTML = highlightCode(code.textContent!, language);
    code.classList.add('hljs');
  });
  return body.innerHTML;
}

const MISSING_TITLE = 'This task was deleted, or it is not shared with you.';

// Turns task links into buttons that show the linked task, keeping the writer's text (or the
// task's current title when the text is empty). A task this workspace does not have keeps the
// text, marked as missing. Built with DOM calls, after DOMPurify.
function showTaskLinks(root: DocumentFragment, resolve: (target: string) => LinkedTask | null): void {
  root.querySelectorAll<HTMLElement>('a[data-task-link]').forEach(link => {
    const target = link.dataset.taskLink!;
    const found = taskLinkTarget(`#${target}`) === null ? null : resolve(target);
    const own = link.textContent!.trim() ? [...link.childNodes] : null;
    if (!found) {
      const mark = document.createElement('span');
      mark.className = 'task-link task-link-missing';
      mark.dataset.taskLink = target;
      mark.title = MISSING_TITLE;
      if (own) mark.append(...own);
      else mark.textContent = 'Missing task';
      link.replaceWith(mark);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'task-link';
    button.dataset.taskLink = target;
    button.dataset.taskNode = found.nodeId;
    button.title = `Show this task${found.goal ? ` in ${found.goal}` : ''}`;
    if (own) button.append(...own);
    else button.textContent = found.title || 'Untitled task';
    link.replaceWith(button);
  });
}

// Sanitized HTML for a task's notes, where single line breaks are kept. Each checkbox that counts
// toward progress becomes an <input data-note-check="N"> (N as in task-notes.ts). They are marked
// with two private characters first, so what is shown always matches what is counted.
// With resolve, task links show the linked task's title from this workspace (see task-links.ts).
export function renderNotes(notes: string, resolve?: (target: string) => LinkedTask | null): string {
  const marked = mapChecks(notes.replace(/[\uE000\uE001]/g, ''), ({ item, done }, before, line) =>
    `${before}\uE000${done ? 'x' : ' '}${item}\uE001${line.slice(before.length + 3)}`);
  const body = document.createElement('template');
  body.innerHTML = renderMarkdown(marked, { breaks: true });
  // Only text becomes a checkbox. A mark inside an attribute, such as a link's title, is left as
  // it is: replacing it in the HTML itself would let the rest of the title out of the attribute.
  const walker = document.createTreeWalker(body.content, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const parts = text.data.split(/\uE000([ x]\d+)\uE001/);
    if (parts.length === 1) continue;
    text.replaceWith(...parts.map((part, index) => {
      if (index % 2 === 0) return part;
      const box = document.createElement('input');
      const item = part.slice(1);
      box.type = 'checkbox';
      box.dataset.noteCheck = item;
      box.setAttribute('aria-label', `Checkbox ${item}`);
      box.toggleAttribute('checked', part[0] === 'x');
      return box;
    }));
  }
  if (resolve) showTaskLinks(body.content, resolve);
  return body.innerHTML;
}
