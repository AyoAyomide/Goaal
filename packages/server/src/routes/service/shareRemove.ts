import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { textOf } from '../../helpers/@rules.ts';
import { reachRelay } from '../../helpers/@relay.ts';

export default class ShareRemove {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { shares }, var: { body = {} } } = this.c;
    if (!textOf(body.memberId)) return Echo.Error(400, 'Say which person to remove.');
    return Echo.Passed(await reachRelay(() => shares.remove(textOf(body.tabId), textOf(body.memberId))));
  }
}
