// Writes to stdout and waits until all of it is written. In the Bun program, console.log to a pipe
// loses what does not fit in the pipe when the program ends before the reader catches up.
import { writeSync } from 'node:fs';
import { isatty } from 'node:tty';

export function write(text: string): void {
  // Only the stream writes every character correctly to a Windows console.
  if (isatty(1)) { process.stdout.write(text); return; }
  let rest: Uint8Array = Buffer.from(text);
  while (rest.length) {
    try { rest = rest.subarray(writeSync(1, rest)); }
    catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // The reader has seen enough, such as `goaal export | head`.
      if (code === 'EPIPE' || code === 'EOF') return;
      if (code !== 'EAGAIN') throw error;
      // The pipe is full: give the reader a moment.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
  }
}

export const print = (text = ''): void => write(`${text}\n`);
export const printJson = (value: unknown): void => print(JSON.stringify(value, null, 2));
