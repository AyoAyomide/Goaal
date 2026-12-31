import type { Env, PublicJwk } from '../../types/_interface.ts';
import { authStoreOf } from './index.ts';

const KEPT = 60 * 1000;
let kept: { from: string | undefined; keys: PublicJwk[]; until: number } | undefined;

// The public keys. Anyone may ask for them, without a limit: every Goaal server needs them, and servers on Cloudflare
// share a few addresses. So they stay in memory, and do not reach the one store that all sign-ins use.
export async function publicKeysOf(env: Env): Promise<PublicJwk[]> {
  if (kept && kept.from === env.AUTH_SIGNING_JWK && kept.until > Date.now()) return kept.keys;
  const keys = await authStoreOf(env).publicJwks();
  kept = { from: env.AUTH_SIGNING_JWK, keys, until: Date.now() + KEPT };
  return keys;
}
