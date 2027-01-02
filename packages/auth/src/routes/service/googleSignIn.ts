import type { Locals, RouteContext } from '../../types/_interface.ts';
import { hashToken } from '../../helpers/@crypto.ts';
import { hasNonce } from '../../helpers/@jwt.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import type { TokenBundle } from '../../models/account/authStore.ts';
import { checkGoogleToken, useGoogleCode } from '../../models/providers/index.ts';
import type { StoreResult } from '../../types/_interface.ts';
import browserTokens from './browserTokens.ts';

export default class GoogleSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, google: sent } = this.c.locals as Locals;
    const used = await useGoogleCode(config, sent);
    if (!used.data) return Echo.Error(used.status, used.errors);
    const { idToken } = used.data;
    if (!await hasNonce(idToken, sent.nonce)) return Echo.Error(401, 'this Google sign-in began somewhere else; try again');
    const google = await checkGoogleToken(config, idToken);
    if (!google.data) return Echo.Error(google.status, google.errors);
    return browserTokens(config, await authStoreOf(this.c.env).signInWithGoogle(google.data, await hashToken(idToken)) as StoreResult<TokenBundle>);
  }
}
