#!/usr/bin/env node
// Starts and stops the local server, which runs in the background. The goaal command works with it.
//
//   goaal-server [--port 4317] [--data-dir <folder>]       from npm; in this folder: npm start -- [...]
//   goaal-server stop [--data-dir <folder>]                 npm stop -- [...]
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
import { VERSION } from './version.ts';

const HELP = `Goaal's server. It keeps your goals and runs in the background.

  goaal-server          start it
  goaal-server stop     stop it

  --port <number>       where it listens (usually 4317)
  --data-dir <folder>   where your goals are (usually ~/.goaal)
  --version, --help

Its settings: .env.example, next to the README of this package.`;

// Apps such as Claude Desktop start `goaal mcp` without the user's PATH. This tells it where Node.js and
// this server are. Always in the home folder: a data folder can come from someone else.
async function rememberPlace(): Promise<void> {
  const folder = join(homedir(), '.goaal');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(join(folder, 'server.json'), JSON.stringify({ node: process.execPath, script: fileURLToPath(import.meta.url) }) + '\n', { mode: 0o600 });
}

try {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Goaal needs Node.js 22.13 or newer. This is ${process.versions.node}. Get it from https://nodejs.org.`);
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, 'data-dir': { type: 'string' }, json: { type: 'boolean' }, version: { type: 'boolean' }, help: { type: 'boolean' }, 'any-port': { type: 'boolean' } } });
  const [action = 'start', ...extra] = positionals;
  const directory = values['data-dir'];
  if (extra.length || !['start', 'stop'].includes(action)) throw new Error('Use start or stop.');
  if (values.help) console.log(HELP);
  else if (values.version) console.log(VERSION);
  else if (action === 'stop') {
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
