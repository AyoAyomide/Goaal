import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { code, state, browserSecret }
export default (c: RouteContext) => {
  const [code, state, browserSecret] = [textOf(c.body.code), textOf(c.body.state), textOf(c.body.browserSecret)];
  if (!code || !state) return Echo.Error(400, 'code and state are required');
  if (!browserSecret) return Echo.Error(400, 'browserSecret from the start of this sign-in is required');
  Object.assign(c.locals, { code, state, browserSecret });
};
