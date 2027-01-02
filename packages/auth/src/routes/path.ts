// The /v1 auth protocol (Email + Password and Sign in with Google):
//
//   GET    /.well-known/jwks.json    standard JWKS { keys: [...] } for packages/server
//   GET    /v1/status                { status: "ok", issuer, audience, email, google }
//   GET    /v1/jwks                  standard JWKS { keys: [...] }
//
//   POST   /v1/signup                Email/password sign-up -> { checkEmail }
//   POST   /v1/signin                Email/password sign-in -> Goaal tokens (or 403 + emailToken if unconfirmed)
//   POST   /v1/signin/google         { code, codeVerifier, nonce, redirectUri } from Google -> Goaal tokens
//   POST   /v1/email/verify/send     Send confirmation email again with { emailToken }
//   POST   /v1/email/verify/confirm  Confirm email with { oobCode }
//   POST   /v1/password/reset/send   Send password reset email -> { sent: true }
//   POST   /v1/password/reset/confirm Confirm password reset with { oobCode, newPassword }
//
//   GET    /v1/me                    Verify Goaal access token -> { user, claims }
//   POST   /v1/token/refresh         Rotate the refresh token -> new Goaal tokens
//   POST   /v1/token/revoke          Revoke the refresh token (and CLI grant if CLI)
//     A browser sends { sessionId }: its refresh token is in an HttpOnly cookie, and never in an answer.
//     The goaal command sends { refreshToken }.
//   DELETE /v1/account               Delete the Goaal account and its goals on SERVER_URL
//
//   POST   /v1/cli/start             Start CLI browser login session
//   POST   /v1/cli/lookup            { userCode } -> label, rough place, time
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
  me: '/me',
  tokenRefresh: '/token/refresh',
  tokenRevoke: '/token/revoke',
  accountDelete: '/account',
  cliStart: '/cli/start',
  cliLookup: '/cli/lookup',
  cliApprove: '/cli/approve',
  cliPoll: '/cli/poll',
  cliGrants: '/cli/grants',
  cliGrantRevoke: '/cli/grants/:grantId',
};
