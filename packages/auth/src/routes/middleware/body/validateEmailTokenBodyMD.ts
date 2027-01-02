import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { emailToken }: issued on /v1/signin when the password matches an unconfirmed sign-up.
export default (c: RouteContext) => {
  const emailToken = textOf(c.body.emailToken);
  if (!emailToken) return Echo.Error(400, 'emailToken is required');
  c.locals.emailToken = emailToken;
};
