import type { RouteContext, ShareEnv } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { textOf } from '../../helpers/@rules.ts';

export default class ShareLeave {
  readonly c: RouteContext<ShareEnv>;
  constructor(c: RouteContext<ShareEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { shares }, var: { body = {} } } = this.c;
    return Echo.Passed(await shares.leave(textOf(body.tabId)));
  }
}
