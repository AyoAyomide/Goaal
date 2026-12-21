import type { Env as WorkerEnv } from '../src/shared.ts';

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {}
  }
}
