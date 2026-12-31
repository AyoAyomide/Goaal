// The /v1 auth protocol:
//
//   GET    /.well-known/jwks.json    standard JWKS { keys: [...] } for packages/server
//   GET    /v1/status                { status: "ok", provider, firebase, oidc }
//   GET    /v1/jwks                  standard JWKS { keys: [...] }
//
//   POST   /v1/signup                Firebase email/password sign-up -> { checkEmail }. The same for an address that has an account
//   POST   /v1/signin                Firebase email/password sign-in -> Goaal tokens, once the email is confirmed
//   POST   /v1/signin/google         Firebase Google sign-in -> Goaal tokens
//   POST   /v1/email/verify/send     Firebase send email confirmation link
//   POST   /v1/email/verify/confirm  Firebase confirm email with oobCode
//   POST   /v1/password/reset/send   Firebase send password reset email
//   POST   /v1/password/reset/confirm Firebase confirm password reset
//
//   POST   /v1/oidc/start            Start generic OpenID Connect PKCE login -> { authorizeUrl, state, browserSecret }
//   POST   /v1/oidc/callback         { code, state, browserSecret } -> Goaal tokens. For a link: signed in as who asked
//
//   GET    /v1/me                    Verify Goaal access token -> { user, claims }
//   POST   /v1/token/refresh         Rotate refresh token -> new Goaal tokens. An old one ends the session
//   POST   /v1/token/revoke          Revoke refresh token (and CLI grant if CLI)
//
//   POST   /v1/account/link          Link a new provider to the signed-in Goaal user
//   POST   /v1/account/unlink        Unlink { identityId } or { providerKey } (requires >= 2 linked)
//   DELETE /v1/account               Delete the Goaal account, its goals and its Firebase account
//
//   POST   /v1/cli/start             Start CLI browser login session
//   POST   /v1/cli/lookup            { userCode } -> which command asks: label, rough place, time
//   POST   /v1/cli/approve           Approve CLI login from signed-in browser
//   POST   /v1/cli/poll              Poll CLI login session for Goaal tokens
//   GET    /v1/cli/grants            List active CLI grants
//   DELETE /v1/cli/grants/:grantId   Revoke a CLI grant
//
// The account and cli routes, other than start and poll, need the token of a browser: that of a command is refused.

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
  cliLookup: '/cli/lookup',
  cliApprove: '/cli/approve',
  cliPoll: '/cli/poll',
  cliGrants: '/cli/grants',
  cliGrantRevoke: '/cli/grants/:grantId',
};
