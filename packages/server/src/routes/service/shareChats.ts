import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { textOf } from '../../helpers/@rules.ts';

export default class ShareChats {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const { env: { shares }, var: { body = {} } } = this.c;
    if (typeof body.on !== 'boolean') return Echo.Error(400, 'Say whether chats are shared: on true or false.');
    return Echo.Passed(await shares.setChats(textOf(body.tabId), body.on));
  }
}
