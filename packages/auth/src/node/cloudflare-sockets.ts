// Replaces `cloudflare:sockets` in the Node.js build (see scripts/build.mjs). TLS certificates are verified.
import { connect as connectPlain, isIP, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import type { Dial, Line } from '../models/mail/smtp.ts';

function lineOf(socket: Socket, hostname: string): Line {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let isOver = false;
  const over = (error?: Error): void => {
    if (isOver) return;
    isOver = true;
    if (error) out.error(error);
    else out.close();
  };
  const hear = (bytes: Uint8Array): void => { if (!isOver) out.enqueue(new Uint8Array(bytes)); };
  const end = (): void => over();
  const readable = new ReadableStream<Uint8Array>({ start(controller) { out = controller; } });
  socket.on('data', hear).on('error', over).on('close', end);
  return {
    readable,
    writable: new WritableStream<Uint8Array>({
      write: bytes => new Promise((resolve, reject) => {
        if (socket.destroyed) return reject(new Error('socket closed'));
        socket.write(bytes, error => (error ? reject(error) : resolve()));
      }),
    }),
    startTls() {
      // Hand off all events to the TLS socket so the old stream never receives post-upgrade errors.
      socket.pause();
      socket.off('data', hear).off('error', over).off('close', end);
      return lineOf(connectTls({ socket, host: hostname, rejectUnauthorized: true, ...nameFor(hostname) }), hostname);
    },
    close: async () => { socket.destroy(); },
  };
}

// IP addresses cannot be passed as TLS SNI servername.
const nameFor = (hostname: string): { servername?: string } => (isIP(hostname) ? {} : { servername: hostname });

export const connect: Dial = ({ hostname, port }, { secureTransport }) =>
  lineOf(secureTransport === 'on' ? connectTls({ host: hostname, port, rejectUnauthorized: true, ...nameFor(hostname) }) : connectPlain({ host: hostname, port }), hostname);
