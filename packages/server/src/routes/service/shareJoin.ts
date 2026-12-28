import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { textOf } from '../../helpers/@rules.ts';
import { reachRelay } from '../../helpers/@relay.ts';

export default class ShareJoin {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { shares }, var: { body = {} } } = this.c;
    return Echo.Passed(await reachRelay(() => shares.join(textOf(body.code) || textOf(body.link), body.profile)));
  }
}
