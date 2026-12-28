#!/usr/bin/env node
// Starts and stops the local server, which runs in the background. The goaal command works with it.
//
//   npm start [-- --port 4317] [--data-dir <folder>]
//   npm stop [-- --data-dir <folder>]
//
// Its settings come from the environment, or from `.env` in the data folder: see config.ts. After a change,
// stop it and start it again.
//
// The goaal command runs it with --json when it needs the server. With --any-port, a port that is in
// use is no problem: only that command and the web app must find the server.
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePort } from '../config.ts';
import { loadEnvFile } from './env-file.ts';
import { dataFolder } from './paths.ts';
import { startPreview, stopPreview } from './preview.ts';

// Apps such as Claude Desktop start `goaal mcp` without the user's PATH. This tells it where Node.js and
// this server are. Always in the home folder: a data folder can come from someone else.
async function rememberPlace(): Promise<void> {
  const folder = join(homedir(), '.goaal');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(join(folder, 'server.json'), JSON.stringify({ node: process.execPath, script: fileURLToPath(import.meta.url) }) + '\n', { mode: 0o600 });
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, 'data-dir': { type: 'string' }, json: { type: 'boolean' }, 'any-port': { type: 'boolean' } } });
  const [action = 'start', ...extra] = positionals;
  const directory = values['data-dir'];
  if (extra.length || !['start', 'stop'].includes(action)) throw new Error('Use start or stop.');
  if (action === 'stop') {
    await stopPreview({ directory });
    console.log('Goaal is stopped.');
  } else {
    await loadEnvFile(dataFolder(directory));
    const started = await startPreview({ directory, anyPort: values['any-port'], ...(values.port === undefined ? {} : { port: parsePort(values.port) }) });
    await rememberPlace().catch(() => {});
    if (values.json) console.log(JSON.stringify(started));
    else for (const note of started.notes ?? []) console.error(note);
    if (!values.json) console.log(`Goaal ${started.alreadyRunning ? 'is already running' : 'is running in the background'} at ${started.url}`);
  }
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
