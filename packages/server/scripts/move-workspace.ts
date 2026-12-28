#!/usr/bin/env node
// Moves the goals of one person or team to another shard, on a Node.js server with sign-in. Stop the server first.
//
//   node packages/server/scripts/move-workspace.ts --data-dir <folder> --workspace <id> --to shard_1
//
// When it stops halfway, run it again, or start the server: that finishes the move too.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readSettings } from '../src/config.ts';
import { openDatabases } from '../src/node/databases.ts';
import { loadEnvFile } from '../src/node/env-file.ts';
import { previewStatus } from '../src/node/preview.ts';

try {
  const { values: { 'data-dir': folder, workspace, to } } = parseArgs({ options: { 'data-dir': { type: 'string' }, workspace: { type: 'string' }, to: { type: 'string' } } });
  if (!folder || !workspace || !to) throw new Error('Use --data-dir <folder> --workspace <id> --to <shard>.');
  const directory = resolve(folder);
  if (!existsSync(join(directory, 'control.db'))) throw new Error(`${directory} has no control.db.`);
  if ((await previewStatus({ directory })).running) throw new Error('Stop the server first: npm stop -- --data-dir <folder>');
  await loadEnvFile(directory);
  const { gateway, close } = openDatabases(directory, readSettings(process.env));
  try { await gateway.moveWorkspace(workspace, to); }
  finally { close(); }
  console.log(`${workspace} is in ${to}.`);
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
