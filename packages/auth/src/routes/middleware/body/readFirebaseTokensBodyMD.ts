import type { RouteContext } from '../../../types/_interface.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { firebaseIdToken?, firebaseIdTokens? }: someone can have linked more than one Firebase account.
export default (c: RouteContext) => {
  const { firebaseIdToken, firebaseIdTokens } = c.body;
  c.locals.firebaseIdTokens = [firebaseIdToken, ...(Array.isArray(firebaseIdTokens) ? firebaseIdTokens.slice(0, 10) : [])].map(textOf).filter(Boolean);
};
