import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { PROVIDER } from '../../../types/_enums.ts';

// New Firebase accounts, only when AUTH_PROVIDER is firebase.
export default (c: RouteContext): Response | void => {
  if (c.locals.config.provider !== PROVIDER.firebase) {
    return Echo.Error(403, 'new accounts can not start with this sign-in service');
  }
};
