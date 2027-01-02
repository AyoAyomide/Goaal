import type { RouteContext } from '../../../types/_interface.ts';
import { SIGN_IN_AGAIN } from '../../../constants/index.ts';
import Echo from '../../../helpers/@response.ts';

// For what gives someone new access to the account. Whoever finds an open browser can't do that. Runs after
// requireBrowserMD.
export default (c: RouteContext): Response | void => {
  if (Date.now() - c.locals.signedInAt! > c.locals.config.recentSignInMs) return Echo.Error(403, SIGN_IN_AGAIN, { signInAgain: true });
};
