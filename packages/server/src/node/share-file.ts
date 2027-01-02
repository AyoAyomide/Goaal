// The shared goals of this computer, in shares.json. It holds the keys, so only you can read it.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { errorCode, writeAtomic } from '../models/files.ts';
import { createShares } from '../models/shares.ts';
import type { Shares, ShareState, ShareStore } from '../models/shares.ts';
import type { OwnGoals } from './own-goals.ts';
import { createSettings } from './settings.ts';

const list = <T>(value: unknown): T[] => Array.isArray(value) ? value : [];

export function createShareFile(directory: string): ShareStore & { file: string } {
  const file = join(directory, 'shares.json');

  async function read(): Promise<ShareState> {
    try {
      const state = JSON.parse(await readFile(file, 'utf8')) as Partial<ShareState>;
      return { relay: state.relay || null, shares: list(state.shares), notices: list(state.notices), past: list(state.past) };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { relay: null, shares: [], notices: [], past: [] };
      throw new Error(`Could not read ${file}: ${(error as Error).message}`, { cause: error });
    }
  }

  return {
    file, read,
    // One process at a time, including the background sync.
    async change(action) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const release = await lockfile.lock(file, {
        realpath: false, stale: 30000, update: 10000,
        retries: { retries: 60, minTimeout: 50, maxTimeout: 500, randomize: true },
      });
      try {
        const state = await read();
        const result = await action(state);
        await writeAtomic(file, JSON.stringify(state, null, 2) + '\n');
        return result;
      } finally { await release(); }
    },
  };
}

export function openShares({ repository, chats, directory }: OwnGoals): Shares {
  return createShares({ repository, chats, directory, store: createShareFile(directory), name: createSettings(directory).name, relay: process.env.GOAAL_RELAY_URL });
}
