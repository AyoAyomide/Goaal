#!/usr/bin/env node
// Starts and stops the local server, which runs in the background. The goaal command works with it.
//
//   npm start [-- --port 4317] [--data-dir <folder>]
//   npm stop [-- --data-dir <folder>]
import { parseArgs } from 'node:util';
import { parsePort, startPreview, stopPreview } from './preview.ts';

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, 'data-dir': { type: 'string' } } });
  const [action = 'start', ...extra] = positionals;
  const directory = values['data-dir'];
  if (extra.length || !['start', 'stop'].includes(action)) throw new Error('Use start or stop.');
  if (action === 'stop') {
    await stopPreview({ directory });
    console.log('Goaal is stopped.');
  } else {
    const { url, alreadyRunning } = await startPreview({ directory, ...(values.port === undefined ? {} : { port: parsePort(values.port) }) });
    console.log(`Goaal ${alreadyRunning ? 'is already running' : 'is running in the background'} at ${url}`);
  }
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
