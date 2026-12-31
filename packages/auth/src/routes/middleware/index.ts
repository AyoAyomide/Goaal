// Each route's middleware chain, in order. Who asks and what they send is checked here;
// services perform the action with c.locals.
import type { Middleware } from '../../types/_interface.ts';
import corsMD from './header/corsMD.ts';
import limitRequestMD, { limitStartMD } from './header/limitRequestMD.ts';
import requireAuthMD, { optionalAuthMD, requireBrowserMD } from './header/requireAuthMD.ts';
import limitPasswordMD from './header/limitPasswordMD.ts';
import requireRecentMD from './header/requireRecentMD.ts';
import newFirebaseAccountMD from './provider/newFirebaseAccountMD.ts';
import onlyWithOidcMD from './provider/onlyWithOidcMD.ts';
import validateGrantIdMD from './params/validateGrantIdMD.ts';
import parseJsonBodyMD, { parseOptionalJsonBodyMD } from './body/parseJsonBodyMD.ts';
import readAgainBodyMD from './body/readAgainBodyMD.ts';
import readFirebaseTokensBodyMD from './body/readFirebaseTokensBodyMD.ts';
import readLabelBodyMD from './body/readLabelBodyMD.ts';
import validateCallbackBodyMD from './body/validateCallbackBodyMD.ts';
import validateEmailBodyMD from './body/validateEmailBodyMD.ts';
import validateFirebaseTokenBodyMD from './body/validateFirebaseTokenBodyMD.ts';
import validateGoogleBodyMD from './body/validateGoogleBodyMD.ts';
import validateLinkBodyMD from './body/validateLinkBodyMD.ts';
import validateNewPasswordBodyMD from './body/validateNewPasswordBodyMD.ts';
import validateOobCodeBodyMD from './body/validateOobCodeBodyMD.ts';
import validatePollBodyMD from './body/validatePollBodyMD.ts';
import validateRedirectUriBodyMD from './body/validateRedirectUriBodyMD.ts';
import validateRefreshTokenBodyMD from './body/validateRefreshTokenBodyMD.ts';
import validateSignInBodyMD from './body/validateSignInBodyMD.ts';
import validateSignUpBodyMD from './body/validateSignUpBodyMD.ts';
import validateUnlinkBodyMD from './body/validateUnlinkBodyMD.ts';
import validateUserCodeBodyMD from './body/validateUserCodeBodyMD.ts';

// Runs before every /v1 route, even one that is not found.
const globalMD: Middleware[] = [corsMD, limitRequestMD];
const statusMD: Middleware[] = [];
const jwksMD: Middleware[] = [];
const signUpMD: Middleware[] = [newFirebaseAccountMD, parseJsonBodyMD, validateEmailBodyMD, validateSignUpBodyMD];
const signInMD: Middleware[] = [parseJsonBodyMD, validateEmailBodyMD, validateSignInBodyMD, limitPasswordMD];
const googleSignInMD: Middleware[] = [parseJsonBodyMD, validateGoogleBodyMD];
const emailVerifySendMD: Middleware[] = [parseJsonBodyMD, validateFirebaseTokenBodyMD];
const emailVerifyConfirmMD: Middleware[] = [parseJsonBodyMD, validateOobCodeBodyMD];
const passwordResetSendMD: Middleware[] = [parseJsonBodyMD, validateEmailBodyMD];
const passwordResetConfirmMD: Middleware[] = [parseJsonBodyMD, validateOobCodeBodyMD, validateNewPasswordBodyMD];
const oidcStartMD: Middleware[] = [limitStartMD, parseOptionalJsonBodyMD, onlyWithOidcMD, validateRedirectUriBodyMD, readAgainBodyMD];
const oidcCallbackMD: Middleware[] = [optionalAuthMD, parseJsonBodyMD, validateCallbackBodyMD];
const meMD: Middleware[] = [requireAuthMD];
const tokenRefreshMD: Middleware[] = [parseJsonBodyMD, validateRefreshTokenBodyMD];
const tokenRevokeMD: Middleware[] = [parseJsonBodyMD, validateRefreshTokenBodyMD];
const accountLinkMD: Middleware[] = [limitStartMD, requireBrowserMD, requireRecentMD, parseJsonBodyMD, validateLinkBodyMD];
const accountUnlinkMD: Middleware[] = [requireBrowserMD, parseJsonBodyMD, validateUnlinkBodyMD];
const accountDeleteMD: Middleware[] = [requireBrowserMD, requireRecentMD, parseOptionalJsonBodyMD, readFirebaseTokensBodyMD];
const cliStartMD: Middleware[] = [limitStartMD, parseOptionalJsonBodyMD, readLabelBodyMD];
const cliLookupMD: Middleware[] = [requireBrowserMD, parseJsonBodyMD, validateUserCodeBodyMD];
const cliApproveMD: Middleware[] = [requireBrowserMD, requireRecentMD, parseJsonBodyMD, validateUserCodeBodyMD, readLabelBodyMD];
const cliPollMD: Middleware[] = [parseJsonBodyMD, validatePollBodyMD];
const cliGrantsMD: Middleware[] = [requireBrowserMD];
const cliGrantRevokeMD: Middleware[] = [requireBrowserMD, validateGrantIdMD];

const routeMD = {
  globalMD,
  statusMD,
  jwksMD,
  signUpMD,
  signInMD,
  googleSignInMD,
  emailVerifySendMD,
  emailVerifyConfirmMD,
  passwordResetSendMD,
  passwordResetConfirmMD,
  oidcStartMD,
  oidcCallbackMD,
  meMD,
  tokenRefreshMD,
  tokenRevokeMD,
  accountLinkMD,
  accountUnlinkMD,
  accountDeleteMD,
  cliStartMD,
  cliLookupMD,
  cliApproveMD,
  cliPollMD,
  cliGrantsMD,
  cliGrantRevokeMD,
};

export default routeMD;
