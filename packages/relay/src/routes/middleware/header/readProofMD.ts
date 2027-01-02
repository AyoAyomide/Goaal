import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// The room proof from `Authorization: Goaal <proof>`. A missing or malformed header is refused
// before reading the body, with the same 404 answer as a share that does not exist.
export default (c: RouteContext) => {
  const proof = /^Goaal ([A-Za-z0-9_-]{43})$/.exec(c.request.headers.get('authorization') ?? '')?.[1] ?? null;
  if (!proof) return Echo.Error(404, 'share not found');
  c.locals.proof = proof;
};
