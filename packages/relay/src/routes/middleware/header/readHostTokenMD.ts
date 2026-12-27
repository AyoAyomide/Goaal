import type { RouteContext } from '../../../types/_interface.ts';

// The host token from `x-host-token`. The room checks it against its stored hash.
export default (c: RouteContext) => {
  c.locals.hostToken = c.request.headers.get('x-host-token');
};
