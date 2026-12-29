import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class Status {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { provider, issuer, audience, firebase, oidc } = this.c.locals.config;
    return Echo.Passed({
      status: 'ok',
      provider,
      issuer,
      audience,
      providers: {
        firebase: firebase.configured,
        oidc: oidc.configured,
      },
    });
  }
}
