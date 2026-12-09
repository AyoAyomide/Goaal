import { spawn, execFile } from 'node:child_process';
import { mkdir, open, readFile, rename, unlink, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';
import { createWorkspaceRepository } from './workspace-repository.js';
import { DEFAULT_APP_PORT, DIST_DIRECTORY } from './app-server.js';

const workerPath = fileURLToPath(new URL('./preview-worker.js', import.meta.url));
const statePath = directory => join(directory, 'preview.json');
const urlFor = state => `http://127.0.0.1:${state.port}`;

export function parsePort(value) {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Port must be a number from 1 to 65535.');
  }
  return Number(value);
}

async function readState(directory) {
  try {
    const state = JSON.parse(await readFile(statePath(directory), 'utf8'));
    if (!Number.isInteger(state.pid) || state.pid < 1 || !Number.isInteger(state.port) ||
        state.port < 1 || state.port > 65535 || typeof state.token !== 'string' ||
        !state.token || state.directory !== directory) return null;
    return state;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function control(state, action, method = 'GET') {
  return fetch(`${urlFor(state)}/api/goaal/${action}`, {
    method, headers: { Authorization: `Bearer ${state.token}` },
    signal: AbortSignal.timeout(1500), redirect: 'error',
  });
}

async function isRunning(state) {
  if (!state) return false;
  try {
    const response = await control(state, 'status');
    if (!response.ok) return false;
    const info = await response.json();
    return info.app === 'goaal' && info.pid === state.pid && info.directory === state.directory;
  } catch { return false; }
}

function publicState(state) {
  return { running: true, pid: state.pid, url: urlFor(state), directory: state.directory, startedAt: state.startedAt };
}

async function locked(directory, action) {
  await mkdir(directory, { recursive: true });
  const release = await lockfile.lock(statePath(directory), {
    realpath: false, retries: { retries: 80, minTimeout: 50, maxTimeout: 250 },
  });
  try { return await action(); }
  finally { await release(); }
}

export async function previewStatus({ directory } = {}) {
  directory = createWorkspaceRepository(directory).directory;
  const state = await readState(directory);
  return await isRunning(state) ? publicState(state) : { running: false, directory };
}

export async function startPreview({ directory, port, distDirectory = DIST_DIRECTORY } = {}) {
  directory = createWorkspaceRepository(directory).directory;
  // Port zero is reserved for tests that ask the OS for a free port.
  const requestedPort = port === 0 ? 0 : parsePort(port ?? process.env.GOAAL_APP_PORT ?? DEFAULT_APP_PORT);
  return locked(directory, async () => {
    const current = await readState(directory);
    if (await isRunning(current)) {
      if (port !== undefined && port !== 0 && requestedPort !== current.port) {
        throw new Error(`Goaal is already running at ${urlFor(current)}. Run goaal stop before changing ports.`);
      }
      return { ...publicState(current), alreadyRunning: true };
    }
    try { await access(join(distDirectory, 'index.html')); }
    catch { throw new Error('Web preview is missing. In a source checkout, run npm run build; for an installed package, reinstall Goaal.'); }
    await unlink(statePath(directory)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const token = randomUUID();
    const log = await open(join(directory, 'preview.log'), 'a', 0o600);
    let child;
    const temporary = `${statePath(directory)}.${randomUUID()}.tmp`;
    try {
      child = spawn(process.execPath, [workerPath, JSON.stringify({ directory, port: requestedPort, distDirectory, token })], {
        detached: true, windowsHide: true, cwd: directory,
        stdio: ['ignore', log.fd, log.fd, 'ipc'],
      });
      const state = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('Goaal did not start within 15 seconds. Check preview.log in your data folder.')), 15000);
        const onError = error => finish(error);
        const onExit = code => finish(new Error(`Goaal exited during startup (${code}). Check preview.log in your data folder.`));
        const onMessage = message => {
          if (message.type === 'ready') finish(null, { ...message.state, token });
          if (message.type === 'error') finish(new Error(message.error));
        };
        function finish(error, result) {
          clearTimeout(timer);
          child.off('error', onError).off('exit', onExit).off('message', onMessage);
          if (error) reject(error); else resolve(result);
        }
        child.once('error', onError).once('exit', onExit).on('message', onMessage);
      });
      await log.close();
      await (async () => {
        const file = await open(temporary, 'wx', 0o600);
        try { await file.writeFile(JSON.stringify(state) + '\n'); }
        finally { await file.close(); }
      })();
      await rename(temporary, statePath(directory));
      await new Promise((resolve, reject) => child.send({ type: 'commit' }, error => error ? reject(error) : resolve()));
      child.disconnect();
      child.unref();
      return { ...publicState(state), alreadyRunning: false };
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

export async function stopPreview({ directory } = {}) {
  directory = createWorkspaceRepository(directory).directory;
  return locked(directory, async () => {
    const state = await readState(directory);
    if (await isRunning(state)) {
      const response = await control(state, 'stop', 'POST');
      if (!response.ok) throw new Error('Could not stop Goaal.');
      await response.text();
      for (let attempt = 0; attempt < 50 && await isRunning(state); attempt++) await delay(100);
      if (await isRunning(state)) throw new Error('Goaal is still stopping. Try goaal status in a moment.');
    }
    await unlink(statePath(directory)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    return { running: false, directory };
  });
}

export async function openPreview(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  await promisify(execFile)(command, args, { timeout: 10000, windowsHide: true });
}
