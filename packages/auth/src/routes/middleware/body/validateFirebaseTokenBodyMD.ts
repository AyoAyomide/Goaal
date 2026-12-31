import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { firebaseIdToken }
export default (c: RouteContext) => {
  const firebaseIdToken = textOf(c.body.firebaseIdToken);
  if (!firebaseIdToken) return Echo.Error(400, 'firebaseIdToken is required');
  c.locals.firebaseIdToken = firebaseIdToken;
};
