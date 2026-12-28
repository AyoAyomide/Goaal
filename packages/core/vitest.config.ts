import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { exportJWK, generateKeyPair } from 'jose';
import { defineConfig } from 'vitest/config';

// Keys made for this run: one the server trusts, and one it does not.
const [trusted, other] = await Promise.all([1, 2].map(() => generateKeyPair('ES256', { extractable: true })));
const jwk = async (key: CryptoKey) => ({ ...await exportJWK(key), alg: 'ES256', kid: 'test' });

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // Smaller limits so the tests can reach them quickly.
      miniflare: { bindings: {
        AUTH_ISSUER: 'https://sign-in.test', AUTH_AUDIENCE: 'goaal-test', AUTH_KEYS: JSON.stringify({ keys: [await jwk(trusted.publicKey)] }),
        TEST_PRIVATE_KEY: JSON.stringify(await jwk(trusted.privateKey)), OTHER_PRIVATE_KEY: JSON.stringify(await jwk(other.privateKey)),
        ALLOWED_ORIGINS: 'https://goaal.app', MAX_GOALS: '12', MAX_TASKS: '400', MAX_BODY_MB: '3',
      } },
    }),
  ],
  test: { include: ['tests/hosted/**/*.test.ts'] },
});
