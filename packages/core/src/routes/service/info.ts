import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class Info {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  execute(): Response {
    const { env: { version, apiVersion }, caller: { paired } } = this.c;
    return Echo.Passed({ app: 'goaal', version, apiVersion, paired });
  }
}
