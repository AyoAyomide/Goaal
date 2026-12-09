import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { createWorkspaceRepository } from './workspace-repository.js';
import { validateChatDatabase } from './chat-schema.js';

export const MAX_CHAT_BYTES = 10 * 1024 * 1024;

export function createChatRepository(directory, { now = Date.now } = {}) {
  const workspace = createWorkspaceRepository(directory);
  const file = join(workspace.directory, 'chats.json');

  async function read() {
    try {
      const bytes = await readFile(file);
      if (bytes.length > MAX_CHAT_BYTES) throw new Error('Chat database exceeds 10 MB.');
      return validateChatDatabase(JSON.parse(bytes.toString('utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return { schemaVersion: 1, revision: 0, threads: [] };
      throw new Error(`Could not read ${file}: ${error.message}. The file was not changed.`);
    }
  }

  async function write(database) {
    validateChatDatabase(database);
    const content = JSON.stringify(database, null, 2) + '\n';
    if (Buffer.byteLength(content) > MAX_CHAT_BYTES) throw new Error('Chat database exceeds 10 MB. Export and archive chats before adding more.');
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try { await handle.writeFile(content); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, file);
    } finally { await unlink(temporary).catch(() => {}); }
  }

  return {
    directory: workspace.directory, file, workspace, now, read,
    async update(expectedRevision, action, replay) {
      await mkdir(workspace.directory, { recursive: true });
      const release = await lockfile.lock(file, {
        realpath: false, stale: 10000, update: 5000,
        retries: { retries: 40, minTimeout: 25, maxTimeout: 250, randomize: true },
      });
      try {
        const database = await read();
        const previous = replay && await replay(database);
        if (previous) return { revision: database.revision, replayed: true, ...previous };
        if (database.revision !== expectedRevision) {
          throw new Error(`Chat revision conflict: expected ${expectedRevision}, current ${database.revision}. Read the chat again before retrying.`);
        }
        const result = await action(database);
        database.revision++;
        await write(database);
        return { revision: database.revision, ...result };
      } finally { await release(); }
    },
  };
}
