import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, open, readFile, rename, unlink, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';
import { DIST_DIRECTORY } from './app-server.ts';
import { parsePort, readSettings } from '../config.ts';
import { dataFolder, SCRIPT_EXTENSION } from './paths.ts';
import { VERSION } from './version.ts';
import { COMMANDS_VERSION } from '../constants/index.ts';

// preview.json: the running worker and the token that controls it.
export interface PreviewState {
  pid: number;
  port: number;
  token: string;
  directory: string;
  startedAt: string;
}

export interface RunningPreview {
  running: true;
  pid: number;
  url: string;
  directory: string;
  startedAt: string;
}

export interface StoppedPreview {
  running: false;
  directory: string;
}

export type PreviewStatus = RunningPreview | StoppedPreview;
// updated: an older Goaal was running, and this version took its place.
// notes: what a person should know, such as a goal that is too big now.
export type StartedPreview = RunningPreview & { alreadyRunning: boolean; updated: boolean; notes?: string[] };

// Sent first, to the worker.
export interface WorkerConfig { directory: string; port: number; anyPort: boolean; distDirectory: string; token: string }
// Messages between this process and preview-worker over IPC.
export type WorkerMessage =
  // Moves the goals of an older Goaal first, which can take longer than a start.
  | { type: 'moving' }
  | { type: 'ready'; state: Omit<PreviewState, 'token'>; notes: string[] }
  | { type: 'error'; error: string }
  | { type: 'commit' };

const START_SECONDS = 15;
const MOVE_SECONDS = 10 * 60;

const isInteger = (value: unknown): value is number => Number.isInteger(value);

const workerPath = fileURLToPath(new URL(`./preview-worker${SCRIPT_EXTENSION}`, import.meta.url));
export const statePath = (directory: string): string => join(directory, 'preview.json');
const urlFor = (state: { port: number }): string => `http://127.0.0.1:${state.port}`;

async function readState(directory: string): Promise<PreviewState | null> {
  try {
    const state: { [key: string]: unknown } = JSON.parse(await readFile(statePath(directory), 'utf8'));
    if (!isInteger(state.pid) || state.pid < 1 || !isInteger(state.port) ||
        state.port < 1 || state.port > 65535 || typeof state.token !== 'string' ||
        !state.token || state.directory !== directory) return null;
    return state as unknown as PreviewState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function control(state: PreviewState, action: string, method = 'GET'): Promise<Response> {
  return fetch(`${urlFor(state)}/api/goaal/${action}`, {
    method, headers: { Authorization: `Bearer ${state.token}` },
    signal: AbortSignal.timeout(1500), redirect: 'error',
  });
}

// The running worker's own answer, or null when it is not running.
async function workerInfo(state: PreviewState | null): Promise<{ [key: string]: unknown } | null> {
  if (!state) return null;
  try {
    const response = await control(state, 'status');
    if (!response.ok) return null;
    const info: { [key: string]: unknown } = await response.json();
    return info.app === 'goaal' && info.pid === state.pid && info.directory === state.directory ? info : null;
  } catch { return null; }
}

const isRunning = async (state: PreviewState | null): Promise<boolean> => await workerInfo(state) !== null;

// Goaal 1.4.0 and older do not report a version. A newer worker is left alone.
export function isOlderVersion(running: unknown, own: string = VERSION): boolean {
  if (typeof running !== 'string') return true;
  const parts = (version: string): number[] => version.split('-')[0]!.split('.').map(Number);
  const [a, b] = [parts(running), parts(own)];
  for (let index = 0; index < 3; index++) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) < (b[index] || 0);
  }
  return false;
}

async function stopWorker(state: PreviewState): Promise<void> {
  const response = await control(state, 'stop', 'POST');
  if (!response.ok) throw new Error('Could not stop Goaal.');
  await response.text();
  // A sync that is running ends first. With a slow relay, that takes a while.
  for (let attempt = 0; attempt < 400 && await isRunning(state); attempt++) await delay(100);
  if (await isRunning(state)) throw new Error('Goaal is still stopping. Try again in a moment.');
}

function publicState(state: PreviewState): RunningPreview {
  return { running: true, pid: state.pid, url: urlFor(state), directory: state.directory, startedAt: state.startedAt };
}

async function locked<T>(directory: string, action: () => Promise<T>): Promise<T> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(statePath(directory), {
    realpath: false, retries: { retries: 80, minTimeout: 50, maxTimeout: 250 },
  });
  try { return await action(); }
  finally { await release(); }
}

export async function previewStatus({ directory }: { directory?: string } = {}): Promise<PreviewStatus> {
  directory = dataFolder(directory);
  const state = await readState(directory);
  // isRunning is false for a missing state.
  return await isRunning(state) ? publicState(state!) : { running: false, directory };
}

// `anyPort`: take another port when this one is in use, such as by the server of another data folder.
export async function startPreview({ directory, port, anyPort = false, distDirectory = DIST_DIRECTORY }: { directory?: string; port?: number; anyPort?: boolean; distDirectory?: string } = {}): Promise<StartedPreview> {
  directory = dataFolder(directory);
  // The worker reads the same settings. Here, wrong ones are refused before anything starts.
  const settings = readSettings(process.env);
  // Port zero is reserved for tests that ask the OS for a free port.
  let requestedPort = port === 0 ? 0 : parsePort(port ?? settings.port);
  return locked(directory, async (): Promise<StartedPreview> => {
    const current = await readState(directory);
    const running = await workerInfo(current);
    let updated = false;
    if (running) {
      if (port !== undefined && port !== 0 && requestedPort !== current!.port) {
        throw new Error(`Goaal is already running at ${urlFor(current!)}. Run goaal stop before changing ports.`);
      }
      // Goaal 2.0.0 had a server without what the goaal command needs.
      const isCurrent = !isOlderVersion(running.version) && Number(running.commands) >= COMMANDS_VERSION;
      if (isCurrent) return { ...publicState(current!), alreadyRunning: true, updated: false };
      updated = true;
    }
    try { await access(join(distDirectory, 'index.html')); }
    catch { throw new Error('Web preview is missing. In a source checkout, run npm run build; for an installed package, reinstall Goaal.'); }
    if (updated) {
      // After an update the old worker still runs, and it may not be able to open the goals. Keep its address.
      requestedPort = current!.port;
      await stopWorker(current!);
    }
    await unlink(statePath(directory)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const token = randomUUID();
    const log = await open(join(directory, 'preview.log'), 'a', 0o600);
    let child: ChildProcess | undefined;
    const temporary = `${statePath(directory)}.${randomUUID()}.tmp`;
    try {
      child = spawn(process.execPath, [workerPath], {
        detached: true, windowsHide: true, cwd: directory,
        stdio: ['ignore', log.fd, log.fd, 'ipc'],
      });
      let notes: string[] = [];
      const state = await new Promise<PreviewState>((resolve, reject) => {
        const waitFor = (seconds: number) => setTimeout(() => finish(new Error(`Goaal did not start within ${seconds} seconds. Check preview.log in your data folder.`)), seconds * 1000);
        let timer = waitFor(START_SECONDS);
        const onError = (error: Error) => finish(error);
        const onExit = (code: number | null) => finish(new Error(`Goaal exited during startup (${code}). Check preview.log in your data folder.`));
        const onMessage = (value: unknown) => {
          const message = value as WorkerMessage;
          if (message.type === 'moving') {
            clearTimeout(timer);
            timer = waitFor(MOVE_SECONDS);
          }
          if (message.type === 'ready') {
            notes = message.notes;
            finish(null, { ...message.state, token });
          }
          if (message.type === 'error') finish(new Error(message.error));
        };
        // child is set above, before this promise is created.
        function finish(error: Error | null, result?: PreviewState) {
          clearTimeout(timer);
          child!.off('error', onError).off('exit', onExit).off('message', onMessage);
          if (error) reject(error); else resolve(result as PreviewState);
        }
        child!.once('error', onError).once('exit', onExit).on('message', onMessage);
        // A worker that ended at once is reported by onExit.
        child!.send({ directory, port: requestedPort, anyPort, distDirectory, token } satisfies WorkerConfig, () => {});
      });
      await log.close();
      await (async () => {
        const file = await open(temporary, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(state) + '\n'); }
        finally { await file.close(); }
      })();
      await rename(temporary, statePath(directory));
      await new Promise<void>((resolve, reject) => child!.send({ type: 'commit' }, error => error ? reject(error) : resolve()));
      child.disconnect();
      child.unref();
      return { ...publicState(state), alreadyRunning: false, updated, ...(notes.length ? { notes } : {}) };
    } catch (error) {
      // This is our newly spawned child, never a PID recovered from a stale file.
      child?.kill();
      if (child?.connected) child.disconnect();
      await log.close().catch(() => {});
      await unlink(temporary).catch(() => {});
      throw error;
    }
  });
}

export async function stopPreview({ directory }: { directory?: string } = {}): Promise<StoppedPreview> {
  directory = dataFolder(directory);
  return locked(directory, async (): Promise<StoppedPreview> => {
    const state = await readState(directory);
    if (await isRunning(state)) await stopWorker(state!);
    await unlink(statePath(directory)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    return { running: false, directory };
  });
}
