// Small file helpers shared by the goal and chat storage.
import { access, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';

export const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

export async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; }
  catch { return false; }
}

// Readers see the old file or the new one, never a partly written one.
export async function writeAtomic(path: string, text: string | Buffer): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

// Windows refuses to rename a folder while another process has a file in it open.
export async function moveFolder(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(errorCode(error) ?? '')) throw error;
      await delay(50);
    }
  }
}

const LOCK_OPTIONS = {
  realpath: false,
  stale: 10000,
  update: 5000,
  retries: { retries: 100, minTimeout: 10, maxTimeout: 150, randomize: true },
};

export const lockFile = (file: string): Promise<() => Promise<void>> => lockfile.lock(file, LOCK_OPTIONS);

// Held while one goal's chats are written, or while its folder moves. It lives outside the
// goal's folder so the folder can move while it is held. Take the workspace lock first when
// both are needed.
export async function lockGoalChats(dataDirectory: string, goalId: string): Promise<() => Promise<void>> {
  const folder = join(dataDirectory, 'locks');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return lockFile(join(folder, `chats-${goalId}`));
}
