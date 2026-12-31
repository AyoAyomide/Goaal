import type { RouteContext } from '../../../types/_interface.ts';

// { again? }: true when someone who is signed in must show that it is still them.
export default (c: RouteContext) => {
  c.locals.again = c.body.again === true;
};
