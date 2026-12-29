import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class Info {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  execute(): Response {
    const { version, apiVersion } = this.c.env;
    return Echo.Passed({ app: 'goaal', version, apiVersion });
  }
}
