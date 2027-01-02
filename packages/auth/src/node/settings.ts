// Validates Node.js startup settings before binding the port. See .env.example.
import { isIP } from 'node:net';
import { MIN_PEPPER_LENGTH, serviceConfig } from '../constants/config.ts';
import { PASSWORD_HASH } from '../types/_enums.ts';
import type { Env } from '../types/_interface.ts';

export const DEFAULT_PORT = 4319;

const isOrigin = (text: string | undefined): boolean => Boolean(text && URL.canParse(text) && /^https?:$/.test(new URL(text).protocol) && new URL(text).origin === text.trim());

export function problemsOf(settings: Record<string, string | undefined>): string[] {
  const problems: string[] = [];
  const config = serviceConfig(settings as unknown as Env);
  for (const name of ['AUTH_ISSUER', 'APP_URL', 'SERVER_URL']) {
    const text = settings[name]?.trim().replace(/\/+$/, '');
    if (!text || !URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) {
      problems.push(`${name} must be an address such as https://${name === 'AUTH_ISSUER' ? 'auth' : name === 'APP_URL' ? 'app' : 'api'}.example.com`);
    }
  }
  if (settings.ALLOWED_ORIGINS?.trim() && !config.allowedOrigins.every(isOrigin)) {
    problems.push('ALLOWED_ORIGINS must be origins such as https://app.example.com, comma-separated with no path');
  }
  if (!config.smtp && !config.google) {
    problems.push('Configure at least one sign-in method: SMTP_HOST and SMTP_FROM for email/password, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Google, or both');
  }
  if (settings.SMTP_HOST?.trim() && !config.smtp) {
    problems.push('SMTP_FROM must be an email address such as Goaal <hello@example.com>');
  }
  if (Boolean(settings.GOOGLE_CLIENT_ID?.trim()) !== Boolean(settings.GOOGLE_CLIENT_SECRET?.trim())) {
    problems.push('Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or leave both empty');
  }
  const smtpSecurity = settings.SMTP_SECURITY?.trim().toLowerCase();
  if (smtpSecurity && !['tls', 'starttls', 'none'].includes(smtpSecurity)) {
    problems.push('SMTP_SECURITY must be tls, starttls, none, or empty');
  }
  const hasUser = Boolean(settings.SMTP_USER?.trim());
  const hasPass = Boolean(settings.SMTP_PASS);
  if (hasUser !== hasPass) {
    problems.push('Set both SMTP_USER and SMTP_PASS, or leave both empty');
  }
  const passwordHash = settings.PASSWORD_HASH?.trim().toLowerCase();
  if (passwordHash && !Object.hasOwn(PASSWORD_HASH, passwordHash)) {
    problems.push('PASSWORD_HASH must be scrypt, pbkdf2, or empty');
  }
  if (config.needsPepper || (settings.PASSWORD_PEPPER?.trim() && !config.passwords.pepper)) {
    problems.push(`PASSWORD_PEPPER must be a random secret of at least ${MIN_PEPPER_LENGTH} characters. Make one with: openssl rand -base64 32`);
  }
  const host = settings.AUTH_HOST?.trim() || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '0.0.0.0') {
    problems.push('AUTH_HOST must be 127.0.0.1 (local/reverse proxy) or 0.0.0.0 (all interfaces)');
  }
  const port = Number(settings.AUTH_PORT?.trim() || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push('AUTH_PORT must be a port number, such as 4319');
  }
  if (settings.ADDRESS_HEADER?.trim() && !/^[A-Za-z0-9-]+$/.test(settings.ADDRESS_HEADER.trim())) {
    problems.push('ADDRESS_HEADER must be a header name such as X-Forwarded-For');
  }
  const trustedProxies = settings.TRUSTED_PROXIES?.trim();
  if (trustedProxies && trustedProxies !== '*') {
    const entries = trustedProxies.split(',').map(ip => ip.trim()).filter(Boolean);
    if (!entries.length || !entries.every(ip => isIP(ip) !== 0)) {
      problems.push('TRUSTED_PROXIES must be * or a comma-separated list of IP addresses such as 127.0.0.1,::1');
    }
  }
  return problems;
}
