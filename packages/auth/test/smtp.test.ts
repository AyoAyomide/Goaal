// What goes over the line to a mail server, which is played by a script here.
import { expect, it } from 'vitest';
import { serviceConfig } from '../src/constants/config.ts';
import { messageOf, senderOf } from '../src/models/mail/message.ts';
import { deliver, type Dial, type Line } from '../src/models/mail/smtp.ts';
import type { Env } from '../src/types/_interface.ts';

const settings = (more: Partial<Env> = {}) => serviceConfig({ SMTP_HOST: 'mail.test', SMTP_USER: 'me', SMTP_PASS: 'pass word', SMTP_FROM: 'Goaal <hello@goaal.test>', ...more } as Env).smtp!;
const MAIL = { to: 'ada@example.com', message: 'Subject: Hi\r\n\r\nHello', hello: 'app.test' };

// Answers each line with what the script says. `heard` is what it got, with TLS: before what came encrypted.
function mailServer(answers: Record<string, string>, greeting = '220 hi\r\n') {
  const heard: string[] = [];
  const asked: unknown[] = [];
  const line = (isSafe: boolean, first: string): Line => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const say = (text: string) => { for (const part of text.match(/[\s\S]{1,7}/g) ?? []) out.enqueue(new TextEncoder().encode(part)); };
    return {
      readable: new ReadableStream<Uint8Array>({ start(controller) { out = controller; if (first) say(first); } }),
      writable: new WritableStream<Uint8Array>({
        write(bytes) {
          const text = new TextDecoder().decode(bytes).trimEnd();
          heard.push((isSafe ? 'TLS:' : '') + text);
          const answer = Object.entries(answers).sort(([a], [b]) => b.length - a.length).find(([start]) => text.startsWith(start))?.[1] ?? '250 ok\r\n';
          if (answer) say(answer);
        },
      }),
      startTls: () => line(true, ''),
      close: async () => {},
    };
  };
  const dial: Dial = (address, options) => { asked.push([address, options.secureTransport]); return line(options.secureTransport === 'on', greeting); };
  return { heard, asked, dial };
}
const EHLO = '250-mail.test\r\n250-STARTTLS\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n';
const GOOD = { EHLO, STARTTLS: '220 go\r\n', AUTH: '235 in\r\n', DATA: '354 go\r\n', QUIT: '221 bye\r\n' };

it('encrypts before it says who it is, and gives the email', async () => {
  const { heard, asked, dial } = mailServer(GOOD);
  await deliver(settings(), MAIL, dial);
  expect(asked).toEqual([[{ hostname: 'mail.test', port: 587 }, 'starttls']]);
  expect(heard).toEqual([
    'EHLO app.test', 'STARTTLS', 'TLS:EHLO app.test', `TLS:AUTH PLAIN ${btoa('\0me\0pass word')}`, 'TLS:MAIL FROM:<hello@goaal.test>',
    'TLS:RCPT TO:<ada@example.com>', 'TLS:DATA', `TLS:${MAIL.message}\r\n.`, 'TLS:QUIT',
  ]);
});

it('uses TLS from the start on port 465, and the older sign-in', async () => {
  const { heard, asked, dial } = mailServer({ ...GOOD, EHLO: '250-x\r\n250 AUTH LOGIN\r\n', 'AUTH LOGIN': '334 VXNlcg==\r\n', [btoa('me')]: '334 UGFzcw==\r\n', [btoa('pass word')]: '235 in\r\n' });
  await deliver(settings({ SMTP_PORT: '465' }), MAIL, dial);
  expect(asked).toEqual([[{ hostname: 'mail.test', port: 465 }, 'on']]);
  expect(heard.slice(0, 4)).toEqual(['TLS:EHLO app.test', 'TLS:AUTH LOGIN', `TLS:${btoa('me')}`, `TLS:${btoa('pass word')}`]);
});

it('sends nothing without encryption, and no words of the mail server into the log', async () => {
  const fails = async (answers: Record<string, string>, more?: Partial<Env>, mail = MAIL, greeting?: string) => {
    const { heard, dial } = mailServer({ ...GOOD, ...answers }, greeting);
    const error = await deliver(settings(more), mail, dial).then(() => 'sent', (reason: Error) => reason.message);
    return [error, heard.length];
  };
  expect(await fails({ EHLO: '250 AUTH PLAIN\r\n' })).toEqual(['the mail server has no encryption (STARTTLS)', 1]);
  expect(await fails({ STARTTLS: '220 go\r\n250 injected\r\n' })).toEqual(['the mail server spoke before the encryption', 2]);
  expect(await fails({ AUTH: '535 no such user me@x\r\n' })).toEqual(['the mail server refused SMTP_USER or SMTP_PASS: 535', 4]);
  expect(await fails({ 'RCPT TO': '550 ada@example.com is unknown\r\n' })).toEqual(['the mail server refused the address: 550', 6]);
  expect(await fails({}, {}, { ...MAIL, to: 'a>\r\nRCPT@example.com' })).toEqual(['this address can not get email', 0]);
  expect(await fails({}, {}, { ...MAIL, to: 'é@example.com' })).toEqual(['the mail server does not take this kind of address', 4]);
  expect(await fails({}, {}, MAIL, 'HTTP/1.1 400 Bad\r\n')).toEqual(['this is not a mail server', 0]);
  expect(await fails({}, { SMTP_PASS: '' })).toEqual(['set both SMTP_USER and SMTP_PASS, or neither', 3]);
  // Only when the host asked for it.
  expect((await fails({ EHLO: '250 ok\r\n' }, { SMTP_SECURITY: 'none', SMTP_USER: '', SMTP_PASS: '' }))[0]).toBe('sent');
});

it('makes an email that nobody can add lines to', () => {
  const mail = { to: 'ada@example.com', subject: 'Hi', intro: 'A & <b>', button: 'Go', link: 'https://app.test/?a=1&b="2"', outro: 'Bye' };
  const message = messageOf({ ...mail, from: 'Zoë\r\nBcc: x@evil.test <hello@goaal.test>' });
  const [head, ...rest] = message.split('\r\n\r\n');
  expect(head).not.toMatch(/^Bcc/m);
  expect(head).toMatch(/^From: =\?utf-8\?B\?[\w+/=]+\?= <hello@goaal\.test>\r\nTo: <ada@example\.com>\r\nSubject: Hi\r\nDate: \w{3}, \d\d \w{3} \d{4} [\d:]{8} \+0000\r\n/);
  expect(message.split('\r\n').every(line => line.length < 200 && !line.startsWith('.'))).toBe(true);
  const html = atob(rest.join('\r\n\r\n').split('text/html')[1]!.split('\r\n\r\n')[1]!.split('\r\n--')[0]!.replace(/\s/g, ''));
  expect(html).toContain('A &#38; &#60;b&#62;');
  expect(html).toContain('href="https://app.test/?a=1&#38;b=&#34;2&#34;"');
  expect(senderOf('hello@goaal.test')).toEqual({ name: 'Goaal', address: 'hello@goaal.test' });
});
