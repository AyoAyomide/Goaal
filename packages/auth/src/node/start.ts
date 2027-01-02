// Runs the sign-in service on your own computer or server with Node.js (no Cloudflare needed).
// Settings are read from .env (see .env.example).
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { nodeEnv } from './env.ts';
import { authServer } from './http.ts';
import { DEFAULT_PORT, problemsOf } from './settings.ts';
import { Storage } from './storage.ts';

const STOP_TIME = 25 * 1000;
const CLOSE_GRACE = 5 * 1000;

async function start(): Promise<void> {
  const cwdEnv = resolve('.env');
  const scriptEnv = join(import.meta.dirname, '.env');
  const envFile = existsSync(cwdEnv) ? cwdEnv : existsSync(scriptEnv) ? scriptEnv : cwdEnv;
  if (existsSync(envFile)) loadEnvFile(envFile);
  const settings = process.env;
  const problems = problemsOf(settings);
  if (problems.length) {
    throw new Error(`The sign-in service did not start. Fix these settings in ${envFile}:\n${problems.map(one => `  - ${one}`).join('\n')}`);
  }

  const folder = resolve(settings.AUTH_DATA_DIR?.trim() || 'data');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let storage: Storage;
  try { storage = new Storage(join(folder, 'auth.db')); } catch (error) {
    if (/locked|busy/i.test((error as Error).message)) throw new Error(`Another sign-in service already uses ${folder}.`);
    throw error;
  }
  const { server, idle } = authServer(nodeEnv(settings, storage).env, settings.ADDRESS_HEADER?.trim(), settings.TRUSTED_PROXIES);
  const [host, port] = [settings.AUTH_HOST?.trim() || '127.0.0.1', Number(settings.AUTH_PORT?.trim() || DEFAULT_PORT)];
  server.once('error', (error: NodeJS.ErrnoException) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another AUTH_PORT.` : error.message);
    process.exit(1);
  });
  server.listen(port, host, () => console.log(`Goaal auth running at http://${host}:${port} (data: ${folder})`));

  let isStopping = false;
  const stop = async (): Promise<void> => {
    if (isStopping) return;
    isStopping = true;
    setTimeout(() => process.exit(1), STOP_TIME).unref();
    const forceClose = setTimeout(() => server.closeAllConnections(), CLOSE_GRACE);
    forceClose.unref();
    await new Promise<void>(done => { server.close(() => done()); server.closeIdleConnections(); });
    clearTimeout(forceClose);
    await idle();
    storage.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop()).on('SIGTERM', () => void stop());
}

start().catch((error: Error) => { console.error(error.message); process.exit(1); });
