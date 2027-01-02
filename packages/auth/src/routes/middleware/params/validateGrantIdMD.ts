import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { GRANT_ID_PATTERN } from '../../../constants/index.ts';

// /:grantId
export default (c: RouteContext) => {
  const grantId = c.params.grantId ?? '';
  if (!GRANT_ID_PATTERN.test(grantId)) return Echo.Error(400, 'invalid grantId');
  c.locals.grantId = grantId;
};
