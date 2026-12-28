// Reads the settings in `.env` in the data folder. Never from the folder where someone runs a command:
// that can be any project, with a `.env` of its own.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { SETTING_NAMES } from '../config.ts';

// Only Goaal's settings count, and one that is already in the environment wins.
export async function loadEnvFile(directory: string): Promise<void> {
  const text = await readFile(join(directory, '.env'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const values = parseEnv(text);
  for (const name of SETTING_NAMES) if (values[name] !== undefined) process.env[name] ??= values[name];
}
