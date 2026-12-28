import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { exportJWK, generateKeyPair } from 'jose';
import { defineConfig } from 'vitest/config';
import { SIGN_IN_SETTINGS } from './tests/goal-suite.ts';

// Keys made for this run: one the server trusts, and one it does not.
const [trusted, other] = await Promise.all([1, 2].map(() => generateKeyPair('ES256', { extractable: true })));
const jwk = async (key: CryptoKey) => JSON.stringify({ ...await exportJWK(key), alg: 'ES256', kid: 'test' });
const keys = {
  GOAAL_AUTH_KEYS: `{"keys":[${await jwk(trusted.publicKey)}]}`,
  TEST_PRIVATE_KEY: await jwk(trusted.privateKey), OTHER_PRIVATE_KEY: await jwk(other.privateKey),
};

const withShards = (shards: string) => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { bindings: { ...SIGN_IN_SETTINGS, ...keys, GOAAL_SHARDS: shards } },
    }),
  ],
  test: { name: `shards: ${shards}`, include: ['tests/cloudflare/**/*.test.ts'] },
});

export default defineConfig({ test: { projects: ['1', '2'].map(withShards) } });
