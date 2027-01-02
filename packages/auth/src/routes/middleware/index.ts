// Each route's middleware chain, in order. Validation happens here; services use c.locals.
import type { Middleware } from '../../types/_interface.ts';
import corsMD from './header/corsMD.ts';
import limitRequestMD, { limitStartMD } from './header/limitRequestMD.ts';
import requireAuthMD, { requireBrowserMD } from './header/requireAuthMD.ts';
import limitPasswordMD from './header/limitPasswordMD.ts';
import requireRecentMD from './header/requireRecentMD.ts';
import onlyWithMailMD from './provider/onlyWithMailMD.ts';
import validateGrantIdMD from './params/validateGrantIdMD.ts';
import parseJsonBodyMD, { parseOptionalJsonBodyMD } from './body/parseJsonBodyMD.ts';
import readLabelBodyMD from './body/readLabelBodyMD.ts';
import validateEmailBodyMD from './body/validateEmailBodyMD.ts';
import validateEmailTokenBodyMD from './body/validateEmailTokenBodyMD.ts';
import validateGoogleBodyMD from './body/validateGoogleBodyMD.ts';
import validateNewPasswordBodyMD from './body/validateNewPasswordBodyMD.ts';
import validateOobCodeBodyMD from './body/validateOobCodeBodyMD.ts';
import validatePollBodyMD from './body/validatePollBodyMD.ts';
import validateRefreshTokenBodyMD from './body/validateRefreshTokenBodyMD.ts';
import validateSignInBodyMD from './body/validateSignInBodyMD.ts';
import validateSignUpBodyMD from './body/validateSignUpBodyMD.ts';
import validateUserCodeBodyMD from './body/validateUserCodeBodyMD.ts';

// Runs before every /v1 route, even one that is not found.
const globalMD: Middleware[] = [corsMD, limitRequestMD];
const statusMD: Middleware[] = [];
const jwksMD: Middleware[] = [];
const signUpMD: Middleware[] = [limitStartMD, onlyWithMailMD, parseJsonBodyMD, validateEmailBodyMD, validateSignUpBodyMD];
const signInMD: Middleware[] = [limitStartMD, onlyWithMailMD, parseJsonBodyMD, validateEmailBodyMD, validateSignInBodyMD, limitPasswordMD];
const googleSignInMD: Middleware[] = [limitStartMD, parseJsonBodyMD, validateGoogleBodyMD];
const emailVerifySendMD: Middleware[] = [onlyWithMailMD, parseJsonBodyMD, validateEmailTokenBodyMD];
const emailVerifyConfirmMD: Middleware[] = [parseJsonBodyMD, validateOobCodeBodyMD];
const passwordResetSendMD: Middleware[] = [onlyWithMailMD, parseJsonBodyMD, validateEmailBodyMD];
const passwordResetConfirmMD: Middleware[] = [parseJsonBodyMD, validateOobCodeBodyMD, validateNewPasswordBodyMD];
const meMD: Middleware[] = [requireAuthMD];
const tokenRefreshMD: Middleware[] = [parseJsonBodyMD, validateRefreshTokenBodyMD];
const tokenRevokeMD: Middleware[] = [parseJsonBodyMD, validateRefreshTokenBodyMD];
const accountDeleteMD: Middleware[] = [requireBrowserMD, requireRecentMD];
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
  meMD,
  tokenRefreshMD,
  tokenRevokeMD,
  accountDeleteMD,
  cliStartMD,
  cliLookupMD,
  cliApproveMD,
  cliPollMD,
  cliGrantsMD,
  cliGrantRevokeMD,
};

export default routeMD;
