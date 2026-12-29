// Settings for packages/auth, read from the Worker environment. Missing or invalid
// numeric values fall back to safe defaults; provider and domain values come only from config.
import type { Env } from '../types/_interface.ts';
import { PROVIDER, type ProviderKind } from '../types/_enums.ts';

const positiveNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const trimmed = (value: string | undefined): string | undefined => {
  const clean = value?.trim();
  return clean ? clean : undefined;
};

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/, '');

export function serviceConfig(env: Env) {
  const rawProvider = trimmed(env.AUTH_PROVIDER)?.toLowerCase();
  const provider: ProviderKind = rawProvider === PROVIDER.oidc ? PROVIDER.oidc : PROVIDER.firebase;

  const issuer = stripTrailingSlash(trimmed(env.AUTH_ISSUER) ?? 'https://auth.goaal.app');
  const audience = trimmed(env.AUTH_AUDIENCE) ?? 'goaal';
  const appUrl = stripTrailingSlash(trimmed(env.APP_URL) ?? 'https://goaal.app');
  const allowedOrigins = (trimmed(env.ALLOWED_ORIGINS) ?? appUrl)
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

  const firebaseProjectId = trimmed(env.FIREBASE_PROJECT_ID);
  const firebaseApiKey = trimmed(env.FIREBASE_API_KEY);
  const firebaseEmulatorHost = trimmed(env.FIREBASE_EMULATOR_HOST)
    ? stripTrailingSlash(trimmed(env.FIREBASE_EMULATOR_HOST)!)
    : undefined;

  const oidcIssuer = trimmed(env.OIDC_ISSUER) ? stripTrailingSlash(trimmed(env.OIDC_ISSUER)!) : undefined;
  const oidcClientId = trimmed(env.OIDC_CLIENT_ID);
  const oidcClientSecret = trimmed(env.OIDC_CLIENT_SECRET);
  const oidcRedirectUri = trimmed(env.OIDC_REDIRECT_URI) ?? `${appUrl}/auth/callback`;
  const oidcScopes = trimmed(env.OIDC_SCOPES) ?? 'openid email profile';

  const smtp = trimmed(env.SMTP_HOST)
    ? {
        host: trimmed(env.SMTP_HOST)!,
        port: positiveNumber(env.SMTP_PORT, 587),
        user: trimmed(env.SMTP_USER),
        pass: trimmed(env.SMTP_PASS),
        from: trimmed(env.SMTP_FROM),
      }
    : undefined;

  return {
    provider,
    issuer,
    audience,
    appUrl,
    allowedOrigins,
    signingJwk: trimmed(env.AUTH_SIGNING_JWK),
    firebase: {
      configured: Boolean(firebaseApiKey && (firebaseProjectId || firebaseEmulatorHost)),
      projectId: firebaseProjectId,
      apiKey: firebaseApiKey,
      emulatorHost: firebaseEmulatorHost,
    },
    oidc: {
      configured: Boolean(oidcIssuer && oidcClientId),
      issuer: oidcIssuer,
      clientId: oidcClientId,
      clientSecret: oidcClientSecret,
      redirectUri: oidcRedirectUri,
      scopes: oidcScopes,
    },
    smtp,
    accessTokenSeconds: positiveNumber(env.ACCESS_TOKEN_SECONDS, 900),
    refreshTokenMs: positiveNumber(env.REFRESH_TOKEN_DAYS, 30) * 24 * 60 * 60 * 1000,
    cliSessionMs: positiveNumber(env.CLI_SESSION_SECONDS, 300) * 1000,
    oidcStateMs: positiveNumber(env.OIDC_STATE_SECONDS, 600) * 1000,
    maxBodyBytes: positiveNumber(env.MAX_BODY_KB, 64) * 1024,
  };
}

export type ServiceConfigShape = ReturnType<typeof serviceConfig>;
