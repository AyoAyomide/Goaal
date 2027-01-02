// One email as text and as HTML.
import { randomToken } from '../../helpers/@crypto.ts';

export interface Mail { from: string; to: string; subject: string; intro: string; button: string; link: string; outro: string }

const base64 = (text: string): string => btoa(Array.from(new TextEncoder().encode(text), byte => String.fromCharCode(byte)).join(''));
// Lines of 76. None can begin with a dot, which would end the email.
const lines = (text: string): string => base64(text).replace(/.{76}(?=.)/g, '$&\r\n');
const escaped = (text: string): string => text.replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`);
const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

// `Goaal <hello@example.com>` or only the address.
export function senderOf(from: string): { name: string; address: string } {
  const match = /^(.*)<([^<>]+)>$/s.exec(from.trim());
  const name = (match?.[1] ?? '').replace(/[\x00-\x1f"\\]/g, ' ').trim();
  return { name: name || 'Goaal', address: (match?.[2] ?? from).trim() };
}

export function messageOf({ from, to, subject, intro, button, link, outro }: Mail): string {
  const { name, address } = senderOf(from);
  const edge = `goaal-${randomToken(12)}`;
  const text = `${intro}\r\n\r\n${link}\r\n\r\n${outro}\r\n`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:24px;font:16px/1.5 system-ui,sans-serif;color:#1e293b"><p>${escaped(intro)}</p>`
    + `<p><a href="${escaped(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#4f46e5;color:#ffffff;text-decoration:none">${escaped(button)}</a></p>`
    + `<p style="font-size:14px;color:#64748b">${escaped(outro)}</p><p style="font-size:12px;color:#64748b;word-break:break-all">${escaped(link)}</p></body></html>`;
  const part = (type: string, body: string): string => `--${edge}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(body)}\r\n`;
  return [
    `From: ${isAscii(name) ? `"${name}"` : `=?utf-8?B?${base64(name)}?=`} <${address}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomToken(16)}@${address.split('@').pop()}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${edge}"`,
    '',
    `${part('text/plain', text)}${part('text/html', html)}--${edge}--`,
  ].join('\r\n');
}
