import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { buildOidcAuthorizeUrl, firebaseLookupIdToken } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

// Links a new sign-in provider to the signed-in Goaal user ID, so the person keeps
// the same Goaal user ID (and all their goals) when switching or adding providers.
export default class AccountLink {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, userId, provider, firebaseIdToken, redirectUri } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);

    if (provider === PROVIDER.firebase) {
      const lookup = await firebaseLookupIdToken(config, firebaseIdToken);
      if (lookup.status !== 200 || !lookup.data) {
        return Echo.Error(lookup.status, lookup.errors ?? 'invalid firebase token');
      }
      return Echo.Result(await store.linkIdentity(userId, lookup.data));
    }

    const stateRecord = await store.createOidcState(redirectUri, { linkUserId: userId });
    const built = await buildOidcAuthorizeUrl(config, {
      state: stateRecord.state,
      codeVerifier: stateRecord.codeVerifier,
      nonce: stateRecord.nonce,
      redirectUri,
    });
    if (built.status !== 200 || !built.data) return Echo.Result(built);
    return Echo.Passed({ ...built.data, browserSecret: stateRecord.browserSecret });
  }
}
