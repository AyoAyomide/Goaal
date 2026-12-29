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
