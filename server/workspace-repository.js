import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { assignShortIds } from '../src/short-ids.js';
import { MAX_NOTES_LENGTH } from '../src/task-notes.js';

export const MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_DATA_DIRECTORY = fileURLToPath(new URL('../data/', import.meta.url));

export function validWorkspace(workspace) {
  if (!workspace || !Array.isArray(workspace.tabs) || !workspace.tabs.length || workspace.tabs.length > 500) return false;
  const ids = new Set();
  let count = 0;
  function nodeValid(node, depth = 0) {
    if (!node || depth > 100 || ++count > 20000 || typeof node.id !== 'string' || !node.id ||
      typeof node.title !== 'string' || node.title.length > 10000 || ids.has(node.id) ||
      (node.notes !== undefined && (typeof node.notes !== 'string' || node.notes.length > MAX_NOTES_LENGTH))) return false;
    ids.add(node.id);
    return node.children === undefined || (Array.isArray(node.children) && node.children.every(child => nodeValid(child, depth + 1)));
  }
  return workspace.tabs.every(tab => {
    if (!tab || typeof tab.id !== 'string' || !tab.id || ids.has(tab.id)) return false;
    ids.add(tab.id);
    return nodeValid(tab.tree);
  });
}

export function createWorkspaceRepository(directory = process.env.GOAAL_DATA_DIR || DEFAULT_DATA_DIRECTORY) {
  const dataDirectory = resolve(directory);
  const file = join(dataDirectory, 'workspace.json');

  async function read() {
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (!Number.isSafeInteger(saved.revision) || saved.revision < 0 || !validWorkspace(saved.workspace)) {
        throw new Error(`Invalid workspace file: ${file}. Restore a valid backup before saving.`);
      }
      assignShortIds(saved.workspace);
      return saved;
    } catch (error) {
      if (error.code === 'ENOENT') return { revision: 0, workspace: null };
      throw error;
    }
  }

  async function write(saved) {
    if (!validWorkspace(saved.workspace)) throw new Error('Invalid workspace: check goal IDs, titles, and task trees.');
    assignShortIds(saved.workspace);
    const json = JSON.stringify(saved, null, 2) + '\n';
    if (Buffer.byteLength(json) > MAX_BYTES) throw new Error('Workspace exceeds 5 MB.');
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(json);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async function locked(action) {
    await mkdir(dataDirectory, { recursive: true });
    // Every writer, including Vite, holds the same cross-process lock.
    const release = await lockfile.lock(file, {
      realpath: false,
      stale: 10000,
      update: 5000,
      retries: { retries: 40, minTimeout: 25, maxTimeout: 250, randomize: true },
    });
    try { return await action(await read()); }
    finally { await release(); }
  }

  return {
    directory: dataDirectory,
    file,
    read,
    async compareAndSwap(revision, workspace) {
      return locked(async current => {
        if (revision !== current.revision) return { conflict: true, saved: current };
        const saved = { revision: current.revision + 1, workspace };
        await write(saved);
        return { conflict: false, saved };
      });
    },
    async update(mutator) {
      return locked(async current => {
        const workspace = current.workspace || { tabs: [] };
        const result = await mutator(workspace);
        await write({ revision: current.revision + 1, workspace });
        return result;
      });
    },
  };
}
