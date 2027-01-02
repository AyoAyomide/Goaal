// Gives one email to a mail server (RFC 5321). Only over an encrypted connection, unless SMTP_SECURITY is none.
import { connect } from 'cloudflare:sockets';
import type { ServiceConfigShape } from '../../constants/config.ts';
import { senderOf } from './message.ts';

type Smtp = NonNullable<ServiceConfigShape['smtp']>;
// What is used of a socket of Workers.
export interface Line {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  startTls(): Line;
  close(): Promise<void>;
}
export type Dial = (address: { hostname: string; port: number }, options: { secureTransport: 'on' | 'starttls' | 'off'; allowHalfOpen: boolean }) => Line;

// Its text goes into the log, so it never has words of the mail server or an address.
export class SmtpError extends Error {}

const TIMEOUT = 20 * 1000;
const MAX_ANSWER = 64 * 1024;
// Nothing that could end the address or the line, and add a command of its own.
const ADDRESS = /^[^\s<>"(),:;\\[\]\x00-\x1f\x7f@]+@[^\s<>"(),:;\\[\]\x00-\x1f\x7f@]+$/;

const utf8 = (text: string): string => btoa(Array.from(new TextEncoder().encode(text), byte => String.fromCharCode(byte)).join(''));

class Talk {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private decoder = new TextDecoder();
  private rest = '';

  constructor(private line: Line) {
    this.reader = line.readable.getReader();
    this.writer = line.writable.getWriter();
  }

  private async answer(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    for (;;) {
      const end = this.rest.indexOf('\n');
      if (end < 0) {
        const { value, done } = await this.reader.read();
        if (done) throw new SmtpError('the mail server hung up');
        this.rest += this.decoder.decode(value, { stream: true });
        if (this.rest.length > MAX_ANSWER) throw new SmtpError('the mail server says too much');
        continue;
      }
      const line = this.rest.slice(0, end).trimEnd();
      this.rest = this.rest.slice(end + 1);
      lines.push(line.slice(4));
      // `250-` has more lines, `250 ` is the last one.
      if (/^\d{3}( |$)/.test(line)) return { code: Number(line.slice(0, 3)), lines };
      if (!/^\d{3}-/.test(line) || lines.length > 200) throw new SmtpError('this is not a mail server');
    }
  }

  // `step`: for the log.
  async say(text: string | null, step: string, expected: number[]): Promise<string[]> {
    if (text !== null) await this.writer.write(new TextEncoder().encode(`${text}\r\n`));
    const { code, lines } = await this.answer();
    if (!expected.includes(code)) throw new SmtpError(`the mail server refused ${step}: ${code}`);
    return lines;
  }

  encrypt(): void {
    // Words from before the encryption can be from anyone in between.
    if (this.rest) throw new SmtpError('the mail server spoke before the encryption');
    this.reader.releaseLock();
    this.writer.releaseLock();
    this.line = this.line.startTls();
    this.reader = this.line.readable.getReader();
    this.writer = this.line.writable.getWriter();
  }

  async close(): Promise<void> {
    await this.line.close();
  }
}

async function talk(smtp: Smtp, { to, message, hello }: { to: string; message: string; hello: string }, line: Talk): Promise<void> {
  const from = senderOf(smtp.from).address;
  const greet = async (): Promise<string[]> => (await line.say(`EHLO ${hello}`, 'EHLO', [250])).map(word => word.toUpperCase());

  await line.say(null, 'the connection', [220]);
  let offers = await greet();
  if (smtp.security === 'starttls') {
    if (!offers.includes('STARTTLS')) throw new SmtpError('the mail server has no encryption (STARTTLS)');
    await line.say('STARTTLS', 'STARTTLS', [220]);
    line.encrypt();
    offers = await greet();
  }

  if (Boolean(smtp.user) !== Boolean(smtp.pass)) {
    throw new SmtpError('set both SMTP_USER and SMTP_PASS, or neither');
  }
  if (smtp.user && smtp.pass) {
    const ways = offers.find(offer => /^AUTH[\s=]/.test(offer))?.split(/[\s=]+/) ?? [];
    if (ways.includes('PLAIN')) await line.say(`AUTH PLAIN ${utf8(`\0${smtp.user}\0${smtp.pass}`)}`, 'SMTP_USER or SMTP_PASS', [235]);
    else if (ways.includes('LOGIN')) {
      await line.say('AUTH LOGIN', 'the sign-in', [334]);
      await line.say(utf8(smtp.user), 'SMTP_USER', [334]);
      await line.say(utf8(smtp.pass), 'SMTP_USER or SMTP_PASS', [235]);
    } else throw new SmtpError('the mail server has no sign-in that Goaal knows');
  }

  // An address such as é@example.com.
  const isWide = /[^\x00-\x7f]/.test(from + to);
  if (isWide && !offers.includes('SMTPUTF8')) throw new SmtpError('the mail server does not take this kind of address');
  await line.say(`MAIL FROM:<${from}>${isWide ? ' SMTPUTF8' : ''}`, 'SMTP_FROM', [250]);
  await line.say(`RCPT TO:<${to}>`, 'the address', [250, 251]);
  await line.say('DATA', 'the email', [354]);
  await line.say(`${message}\r\n.`, 'the email', [250]);
  // It has the email. Whether it says goodbye does not matter.
  await line.say('QUIT', 'QUIT', [221]).catch(() => {});
}

export async function deliver(smtp: Smtp, mail: { to: string; message: string; hello: string }, dial: Dial = connect as unknown as Dial): Promise<void> {
  if (!ADDRESS.test(mail.to)) throw new SmtpError('this address can not get email');
  if (!ADDRESS.test(senderOf(smtp.from).address)) throw new SmtpError('SMTP_FROM is not an email address');
  const line = new Talk(dial({ hostname: smtp.host, port: smtp.port }, { secureTransport: smtp.security === 'tls' ? 'on' : smtp.security === 'starttls' ? 'starttls' : 'off', allowHalfOpen: false }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = talk(smtp, mail, line);
  try {
    await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SmtpError('the mail server took too long')), TIMEOUT); })]);
  } finally {
    clearTimeout(timer);
    // After a timeout it still waits for an answer, which fails now.
    work.catch(() => {});
    await line.close().catch(() => {});
  }
}
