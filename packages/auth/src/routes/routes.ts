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
import CliLookup from './service/cliLookup.ts';
import CliApprove from './service/cliApprove.ts';
import CliPoll from './service/cliPoll.ts';
import CliGrants from './service/cliGrants.ts';
import CliGrantRevoke from './service/cliGrantRevoke.ts';

export default () => {
  const route = new Router(ROUTE_PREFIX);

  route.use(routeMD.globalMD);

  route.get(routePath.status, routeMD.statusMD, c => new Status(c).execute());
  route.get(routePath.jwks, routeMD.jwksMD, c => new Jwks(c).execute());

  // Firebase Auth flows
  route.post(routePath.signUp, routeMD.signUpMD, c => new PasswordSignUp(c).execute());
  route.post(routePath.signIn, routeMD.signInMD, c => new PasswordSignIn(c).execute());
  route.post(routePath.googleSignIn, routeMD.googleSignInMD, c => new GoogleSignIn(c).execute());
  route.post(routePath.emailVerifySend, routeMD.emailVerifySendMD, c => new ConfirmEmail(c, 'send').execute());
  route.post(routePath.emailVerifyConfirm, routeMD.emailVerifyConfirmMD, c => new ConfirmEmail(c, 'confirm').execute());
  route.post(routePath.passwordResetSend, routeMD.passwordResetSendMD, c => new ResetPassword(c, 'send').execute());
  route.post(routePath.passwordResetConfirm, routeMD.passwordResetConfirmMD, c => new ResetPassword(c, 'confirm').execute());

  // Generic OpenID Connect flows
  route.post(routePath.oidcStart, routeMD.oidcStartMD, c => new OidcStart(c).execute());
  route.post(routePath.oidcCallback, routeMD.oidcCallbackMD, c => new OidcCallback(c).execute());

  // Goaal token & account lifecycle
  route.get(routePath.me, routeMD.meMD, c => new TokenMe(c).execute());
  route.post(routePath.tokenRefresh, routeMD.tokenRefreshMD, c => new TokenRefresh(c).execute());
  route.post(routePath.tokenRevoke, routeMD.tokenRevokeMD, c => new TokenRevoke(c).execute());
  route.post(routePath.accountLink, routeMD.accountLinkMD, c => new AccountLink(c).execute());
  route.post(routePath.accountUnlink, routeMD.accountUnlinkMD, c => new AccountUnlink(c).execute());
  route.delete(routePath.accountDelete, routeMD.accountDeleteMD, c => new AccountDelete(c).execute());

  // CLI browser login & grant management
  route.post(routePath.cliStart, routeMD.cliStartMD, c => new CliStart(c).execute());
  route.post(routePath.cliLookup, routeMD.cliLookupMD, c => new CliLookup(c).execute());
  route.post(routePath.cliApprove, routeMD.cliApproveMD, c => new CliApprove(c).execute());
  route.post(routePath.cliPoll, routeMD.cliPollMD, c => new CliPoll(c).execute());
  route.get(routePath.cliGrants, routeMD.cliGrantsMD, c => new CliGrants(c).execute());
  route.delete(routePath.cliGrantRevoke, routeMD.cliGrantRevokeMD, c => new CliGrantRevoke(c).execute());

  return route;
};
