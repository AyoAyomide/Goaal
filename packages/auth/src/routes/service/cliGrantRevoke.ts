import type { RouteContext } from '../../types/_interface.ts';
import { GRANT_ID_PATTERN } from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliGrantRevoke {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const grantId = this.c.params.grantId ?? '';
    if (!GRANT_ID_PATTERN.test(grantId)) {
      return Echo.Error(400, 'invalid grantId');
    }
    const result = await authStoreOf(this.c.env).revokeCliGrant(this.c.locals.userId!, grantId);
    return Echo.Result(result);
  }
}
