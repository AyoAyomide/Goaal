import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { buildOidcAuthorizeUrl } from '../../models/providers/index.ts';

export default class OidcStart {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, redirectUri, again } = this.c.locals as Required<Locals>;
    const stateRecord = await authStoreOf(this.c.env).createOidcState(redirectUri, { again });
    const built = await buildOidcAuthorizeUrl(config, {
      state: stateRecord.state,
      codeVerifier: stateRecord.codeVerifier,
      nonce: stateRecord.nonce,
      redirectUri,
      again,
    });
    if (built.status !== 200 || !built.data) return Echo.Result(built);
    // For the callback. The web app keeps it in this browser only.
    return Echo.Passed({ ...built.data, browserSecret: stateRecord.browserSecret });
  }
}
