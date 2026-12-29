import type { RouteContext, ShareEnv } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class ShareDismiss {
  readonly c: RouteContext<ShareEnv>;
  constructor(c: RouteContext<ShareEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { shares } = this.c.env;
    return Echo.Passed(await shares.dismissNotices());
  }
}
