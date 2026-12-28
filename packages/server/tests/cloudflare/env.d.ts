import type { WorkerEnv } from '../../src/cloudflare/index.ts';

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv { TEST_PRIVATE_KEY: string; OTHER_PRIVATE_KEY: string }
  }
}
