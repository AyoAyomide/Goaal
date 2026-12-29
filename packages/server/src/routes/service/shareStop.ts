import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { textOf } from '../../helpers/@rules.ts';

export default class ShareStop {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { shares }, var: { body = {} } } = this.c;
    return Echo.Passed(await shares.stop(textOf(body.tabId)));
  }
}
