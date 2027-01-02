// Token/session types and email kinds.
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
