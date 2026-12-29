// The /v1 auth protocol:
//
//   GET    /.well-known/jwks.json    standard JWKS { keys: [...] } for packages/server
//   GET    /v1/status                { status: "ok", provider, firebase, oidc }
//   GET    /v1/jwks                  standard JWKS { keys: [...] }
//
//   POST   /v1/signup                Firebase email/password sign-up -> Goaal tokens
//   POST   /v1/signin                Firebase email/password sign-in -> Goaal tokens
//   POST   /v1/signin/google         Firebase Google sign-in -> Goaal tokens
//   POST   /v1/email/verify/send     Firebase send email confirmation link
//   POST   /v1/email/verify/confirm  Firebase confirm email with oobCode
//   POST   /v1/password/reset/send   Firebase send password reset email
//   POST   /v1/password/reset/confirm Firebase confirm password reset
//
//   POST   /v1/oidc/start            Start generic OpenID Connect PKCE login
//   POST   /v1/oidc/callback         Exchange OIDC code & verify id_token -> Goaal tokens
//
//   GET    /v1/me                    Verify Goaal access token -> { user, claims }
//   POST   /v1/token/refresh         Rotate refresh token -> new Goaal tokens
//   POST   /v1/token/revoke          Revoke refresh token (and CLI grant if CLI)
//
//   POST   /v1/account/link          Link a new provider to the signed-in Goaal user
//   POST   /v1/account/unlink        Unlink an old provider (requires >= 2 linked)
//   DELETE /v1/account               Delete the Goaal account and all tokens/grants
//
//   POST   /v1/cli/start             Start CLI browser login session
//   POST   /v1/cli/approve           Approve CLI login from signed-in browser
//   POST   /v1/cli/poll              Poll CLI login session for Goaal tokens
//   GET    /v1/cli/grants            List active CLI grants
//   DELETE /v1/cli/grants/:grantId   Revoke a CLI grant

export const ROUTE_PREFIX = '/v1';

export const routePath = {
  status: '/status',
  jwks: '/jwks',
  signUp: '/signup',
  signIn: '/signin',
  googleSignIn: '/signin/google',
  emailVerifySend: '/email/verify/send',
  emailVerifyConfirm: '/email/verify/confirm',
  passwordResetSend: '/password/reset/send',
  passwordResetConfirm: '/password/reset/confirm',
  oidcStart: '/oidc/start',
  oidcCallback: '/oidc/callback',
  me: '/me',
  tokenRefresh: '/token/refresh',
  tokenRevoke: '/token/revoke',
  accountLink: '/account/link',
  accountUnlink: '/account/unlink',
  accountDelete: '/account',
  cliStart: '/cli/start',
  cliApprove: '/cli/approve',
  cliPoll: '/cli/poll',
  cliGrants: '/cli/grants',
  cliGrantRevoke: '/cli/grants/:grantId',
};
