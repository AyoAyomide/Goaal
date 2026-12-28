import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { exportJWK, generateKeyPair } from 'jose';
import { defineConfig } from 'vitest/config';
import { SIGN_IN_SETTINGS } from './tests/goal-suite.ts';

// Keys made for this run: one the server trusts, and one it does not.
const [trusted, other] = await Promise.all([1, 2].map(() => generateKeyPair('ES256', { extractable: true })));
const jwk = async (key: CryptoKey) => ({ ...await exportJWK(key), alg: 'ES256', kid: 'test' });

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { bindings: {
        ...SIGN_IN_SETTINGS, GOAAL_AUTH_KEYS: JSON.stringify({ keys: [await jwk(trusted.publicKey)] }),
        TEST_PRIVATE_KEY: JSON.stringify(await jwk(trusted.privateKey)), OTHER_PRIVATE_KEY: JSON.stringify(await jwk(other.privateKey)),
      } },
    }),
  ],
  test: { include: ['tests/cloudflare/**/*.test.ts'] },
});
