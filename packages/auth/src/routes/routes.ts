import { Router } from './router.ts';
import { ROUTE_PREFIX, routePath } from './path.ts';
import routeMD from './middleware/index.ts';
import Status from './service/status.ts';
import Jwks from './service/jwks.ts';
import PasswordSignUp from './service/passwordSignUp.ts';
import PasswordSignIn from './service/passwordSignIn.ts';
import GoogleSignIn from './service/googleSignIn.ts';
import ConfirmEmail from './service/confirmEmail.ts';
import ResetPassword from './service/resetPassword.ts';
import OidcStart from './service/oidcStart.ts';
import OidcCallback from './service/oidcCallback.ts';
import TokenMe from './service/tokenMe.ts';
import TokenRefresh from './service/tokenRefresh.ts';
import TokenRevoke from './service/tokenRevoke.ts';
import AccountLink from './service/accountLink.ts';
import AccountUnlink from './service/accountUnlink.ts';
import AccountDelete from './service/accountDelete.ts';
import CliStart from './service/cliStart.ts';
import CliApprove from './service/cliApprove.ts';
import CliPoll from './service/cliPoll.ts';
import CliGrants from './service/cliGrants.ts';
import CliGrantRevoke from './service/cliGrantRevoke.ts';

export default () => {
  const route = new Router(ROUTE_PREFIX);

  route.use(routeMD.globalMD);

  route.get(routePath.status, routeMD.publicMD, c => new Status(c).execute());
  route.get(routePath.jwks, routeMD.publicMD, c => new Jwks(c).execute());

  // Firebase Auth flows
  route.post(routePath.signUp, routeMD.jsonBodyMD, c => new PasswordSignUp(c).execute());
  route.post(routePath.signIn, routeMD.jsonBodyMD, c => new PasswordSignIn(c).execute());
  route.post(routePath.googleSignIn, routeMD.jsonBodyMD, c => new GoogleSignIn(c).execute());
  route.post(routePath.emailVerifySend, routeMD.jsonBodyMD, c => new ConfirmEmail(c, 'send').execute());
  route.post(routePath.emailVerifyConfirm, routeMD.jsonBodyMD, c => new ConfirmEmail(c, 'confirm').execute());
  route.post(routePath.passwordResetSend, routeMD.jsonBodyMD, c => new ResetPassword(c, 'send').execute());
  route.post(routePath.passwordResetConfirm, routeMD.jsonBodyMD, c => new ResetPassword(c, 'confirm').execute());

  // Generic OpenID Connect flows
  route.post(routePath.oidcStart, routeMD.optionalJsonBodyMD, c => new OidcStart(c).execute());
  route.post(routePath.oidcCallback, routeMD.jsonBodyMD, c => new OidcCallback(c).execute());

  // Goaal token & account lifecycle
  route.get(routePath.me, routeMD.authMD, c => new TokenMe(c).execute());
  route.post(routePath.tokenRefresh, routeMD.jsonBodyMD, c => new TokenRefresh(c).execute());
  route.post(routePath.tokenRevoke, routeMD.jsonBodyMD, c => new TokenRevoke(c).execute());
  route.post(routePath.accountLink, routeMD.authJsonMD, c => new AccountLink(c).execute());
  route.post(routePath.accountUnlink, routeMD.authJsonMD, c => new AccountUnlink(c).execute());
  route.delete(routePath.accountDelete, routeMD.authOptionalJsonMD, c => new AccountDelete(c).execute());

  // CLI browser login & grant management
  route.post(routePath.cliStart, routeMD.optionalJsonBodyMD, c => new CliStart(c).execute());
  route.post(routePath.cliApprove, routeMD.authJsonMD, c => new CliApprove(c).execute());
  route.post(routePath.cliPoll, routeMD.jsonBodyMD, c => new CliPoll(c).execute());
  route.get(routePath.cliGrants, routeMD.authMD, c => new CliGrants(c).execute());
  route.delete(routePath.cliGrantRevoke, routeMD.authMD, c => new CliGrantRevoke(c).execute());

  return route;
};
