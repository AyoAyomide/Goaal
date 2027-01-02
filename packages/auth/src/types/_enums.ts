// Token/session types, email kinds and password algorithms.
export const GRANT_KIND = {
  web: 'web',
  cli: 'cli',
} as const;

export type GrantKind = (typeof GRANT_KIND)[keyof typeof GRANT_KIND];

export const EMAIL_KIND = {
  confirm: 'confirm',
  reset: 'reset',
} as const;

export type EmailKind = (typeof EMAIL_KIND)[keyof typeof EMAIL_KIND];

// The algorithm for new password hashes, and the first part of each saved hash.
export const PASSWORD_HASH = {
  scrypt: 'scrypt',
  pbkdf2: 'pbkdf2',
} as const;

export type PasswordHash = (typeof PASSWORD_HASH)[keyof typeof PASSWORD_HASH];
