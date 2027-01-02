// Settings for packages/auth, read from the Worker or Node.js environment.
import { PASSWORD_HASH, type PasswordHash } from '../types/_enums.ts';
import type { Env } from '../types/_interface.ts';

export const MIN_PEPPER_LENGTH = 32;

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
  const issuer = stripTrailingSlash(trimmed(env.AUTH_ISSUER) ?? 'https://auth.goaal.app');
  const audience = trimmed(env.AUTH_AUDIENCE) ?? 'goaal';
  const appUrl = stripTrailingSlash(trimmed(env.APP_URL) ?? 'https://goaal.app');
  const allowedOrigins = (trimmed(env.ALLOWED_ORIGINS) ?? appUrl)
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

  const serverUrl = trimmed(env.SERVER_URL);

  const smtpHost = trimmed(env.SMTP_HOST);
  const smtpFrom = trimmed(env.SMTP_FROM) ?? trimmed(env.SMTP_USER);
  const smtpPort = positiveNumber(env.SMTP_PORT, 587);
  const smtpSecurity = trimmed(env.SMTP_SECURITY)?.toLowerCase();
  const smtp = smtpHost && smtpFrom?.includes('@')
    ? {
        host: smtpHost,
        port: smtpPort,
        // tls: encrypted from the start (465). starttls: upgrade after EHLO (587). none: local tests only.
        security: smtpSecurity === 'tls' || smtpSecurity === 'starttls' || smtpSecurity === 'none' ? smtpSecurity : smtpPort === 465 ? 'tls' : 'starttls',
        user: trimmed(env.SMTP_USER),
        pass: env.SMTP_PASS || undefined,
        from: smtpFrom,
      } as const
    : undefined;

  const algorithm: PasswordHash = trimmed(env.PASSWORD_HASH)?.toLowerCase() === PASSWORD_HASH.pbkdf2 ? PASSWORD_HASH.pbkdf2 : PASSWORD_HASH.scrypt;
  const pepper = trimmed(env.PASSWORD_PEPPER);
  // A pepper that is too short counts as none. With scrypt it only checks hashes made with pbkdf2 before.
  const strongPepper = pepper && pepper.length >= MIN_PEPPER_LENGTH ? pepper : undefined;

  // Google needs both: see problemsOf() in node/settings.ts.
  const [googleClientId, googleClientSecret] = [trimmed(env.GOOGLE_CLIENT_ID), trimmed(env.GOOGLE_CLIENT_SECRET)];

  return {
    issuer,
    // Browsers only take cookies marked `Secure` over HTTPS. Without it: local tests.
    isSecure: issuer.startsWith('https://'),
    audience,
    appUrl,
    allowedOrigins,
    serverUrl: serverUrl && stripTrailingSlash(serverUrl),
    signingJwk: trimmed(env.AUTH_SIGNING_JWK),
    google: googleClientId && googleClientSecret ? { clientId: googleClientId, clientSecret: googleClientSecret } : undefined,
    smtp,
    passwords: { algorithm, pepper: strongPepper },
    needsPepper: algorithm === PASSWORD_HASH.pbkdf2 && !strongPepper,
    accessTokenSeconds: positiveNumber(env.ACCESS_TOKEN_SECONDS, 900),
    refreshTokenMs: positiveNumber(env.REFRESH_TOKEN_DAYS, 7) * 24 * 60 * 60 * 1000,
    refreshGraceMs: positiveNumber(env.REFRESH_GRACE_SECONDS, 60) * 1000,
    maxCliGrants: positiveNumber(env.MAX_CLI_GRANTS, 32),
    cliSessionMs: positiveNumber(env.CLI_SESSION_SECONDS, 300) * 1000,
    maxPasswordTries: positiveNumber(env.MAX_PASSWORD_TRIES, 10),
    passwordWaitMs: positiveNumber(env.PASSWORD_WAIT_MINUTES, 15) * 60 * 1000,
    maxEmailsPerHour: positiveNumber(env.MAX_EMAILS_PER_HOUR, 3),
    confirmLinkMs: positiveNumber(env.CONFIRM_LINK_HOURS, 72) * 60 * 60 * 1000,
    resetLinkMs: positiveNumber(env.RESET_LINK_MINUTES, 60) * 60 * 1000,
    recentSignInMs: positiveNumber(env.RECENT_SIGN_IN_MINUTES, 10) * 60 * 1000,
    maxBodyBytes: positiveNumber(env.MAX_BODY_KB, 64) * 1024,
  };
}

export type ServiceConfigShape = ReturnType<typeof serviceConfig>;
