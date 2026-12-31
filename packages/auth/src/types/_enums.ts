// Supported sign-in providers and token/session types.
export const PROVIDER = {
  firebase: 'firebase',
  oidc: 'oidc',
} as const;

export type ProviderKind = (typeof PROVIDER)[keyof typeof PROVIDER];

export const GRANT_KIND = {
  web: 'web',
  cli: 'cli',
} as const;

export type GrantKind = (typeof GRANT_KIND)[keyof typeof GRANT_KIND];

// The emails that Firebase sends for us.
export const EMAIL_KIND = {
  confirm: 'confirm',
  reset: 'reset',
} as const;

export type EmailKind = (typeof EMAIL_KIND)[keyof typeof EMAIL_KIND];
