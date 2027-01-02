// The contents of files in a folder, with a folder for each workspace. See models/workspace-files.ts.
import { mkdirSync } from 'node:fs';
import { mkdir, open, readFile, rm, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errorCode, writeAtomic } from '../models/files.ts';
import type { FileContents } from '../models/workspace-files.ts';

export function createFileFolder(folder: string): FileContents {
  // Fails at the start of the server when it cannot be a folder.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const pathOf = (key: string): string => {
    if (!/^[A-Za-z0-9_-]+\/(?:history\/)?[a-f0-9]{64}$/.test(key)) throw new Error('Invalid file key.');
    return join(folder, key);
  };
  const orMissing = (error: unknown): null => { if (errorCode(error) === 'ENOENT') return null; throw error; };
  return {
    async put(key, bytes) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeAtomic(path, Buffer.from(bytes));
    },
    get: key => readFile(pathOf(key)).catch(orMissing),
    async head(key) {
      const handle = await open(pathOf(key), 'r').catch(orMissing);
      if (!handle) return null;
      try {
        const info = await handle.stat();
        const prefix = new Uint8Array(Math.min(64, info.size));
        if (prefix.length) await handle.read(prefix, 0, prefix.length, 0);
        return { size: info.size, prefix };
      } finally { await handle.close(); }
    },
    delete: async key => { await unlink(pathOf(key)).catch(orMissing); },
    async deleteAll(workspaceId) {
      if (!/^[A-Za-z0-9_-]+$/.test(workspaceId)) throw new Error('Invalid workspace ID.');
      await rm(join(folder, workspaceId), { recursive: true, force: true });
    },
  };
}
