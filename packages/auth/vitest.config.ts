import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          AUTH_ISSUER: 'https://auth.test',
          AUTH_AUDIENCE: 'goaal',
          AUTH_PROVIDER: 'firebase',
          FIREBASE_PROJECT_ID: 'goaal-test',
          FIREBASE_API_KEY: 'test-api-key',
          FIREBASE_EMULATOR_HOST: 'http://127.0.0.1:9099',
          GOOGLE_CLIENT_ID: 'goaal.apps.googleusercontent.com',
          OIDC_ISSUER: 'https://oidc.test',
          OIDC_CLIENT_ID: 'goaal-client',
          OIDC_CLIENT_SECRET: 'goaal-secret',
          OIDC_REDIRECT_URI: 'https://app.test/auth/callback',
          APP_URL: 'https://app.test',
          ALLOWED_ORIGINS: 'https://app.test',
          SERVER_URL: 'https://server.test',
          ACCESS_TOKEN_SECONDS: '900',
          REFRESH_TOKEN_DAYS: '7',
          CLI_SESSION_SECONDS: '300',
        },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
});
