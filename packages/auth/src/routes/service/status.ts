import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class Status {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { issuer, audience, smtp, needsPepper, google } = this.c.locals.config;
    return Echo.Passed({
      status: 'ok',
      issuer,
      audience,
      email: Boolean(smtp) && !needsPepper,
      google: google ? { clientId: google.clientId } : null,
    });
  }
}
