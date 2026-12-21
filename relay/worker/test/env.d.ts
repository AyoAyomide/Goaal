import type { Env as WorkerEnv } from '../src/types/_interface.ts';

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {}
  }
}
