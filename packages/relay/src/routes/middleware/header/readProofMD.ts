import type { RouteContext } from '../../../types/_interface.ts';

// The room proof from `Authorization: Goaal <proof>`. A missing or bad one is left null:
// the room then answers "share not found", the same as for a share that does not exist.
export default (c: RouteContext) => {
  c.locals.proof = /^Goaal ([A-Za-z0-9_-]{43})$/.exec(c.request.headers.get('authorization') ?? '')?.[1] ?? null;
};
