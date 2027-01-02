import type { RouteContext } from '../../../types/_interface.ts';

// The member token from `x-member-token`. The room checks it against its stored hash.
export default (c: RouteContext) => {
  c.locals.memberToken = c.request.headers.get('x-member-token');
};
