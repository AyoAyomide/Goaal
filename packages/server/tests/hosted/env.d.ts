import type { HostedEnv } from '../../src/hosted/config.ts';

declare global {
  namespace Cloudflare {
    interface Env extends HostedEnv { TEST_PRIVATE_KEY: string; OTHER_PRIVATE_KEY: string }
  }
}
