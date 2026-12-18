// Safe HTML for attachment previews. Loaded on demand: marked, DOMPurify and highlight.js
// are most of the web app's size and are only needed once a preview opens.
//
//   renderMarkdown(text)          -> sanitized HTML (marked + DOMPurify; links open in a new
//                                    tab with noopener; task-list inputs become disabled
//                                    checkboxes; fenced code highlighted).
//   highlightCode(text, language) -> HTML for a <code class="hljs"> element: highlight.js output
//                                    for a known language, otherwise the escaped text.
//
// Both results may be bound with v-html. Never v-html any other attachment, note or title text.
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import { escapeHtml } from './attachments-view.ts';

const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Remote images stay explicit links; attached images have their own local preview.
    image: ({ href, text }) => `<a href="${escapeHtml(href)}">Image: ${escapeHtml(text || href)}</a>`,
  },
});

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

