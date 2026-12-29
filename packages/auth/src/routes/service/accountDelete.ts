import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseDeleteAccount } from '../../models/providers/index.ts';

export default class AccountDelete {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const userId = this.c.locals.userId!;
    const { firebaseIdToken } = this.c.body;

    // If the user also passed their Firebase ID token, delete the Firebase Auth account too.
    if (typeof firebaseIdToken === 'string' && firebaseIdToken.trim()) {
      const fbDeleted = await firebaseDeleteAccount(this.c.locals.config, firebaseIdToken.trim());
      if (fbDeleted.status !== 200) {
        return Echo.Error(fbDeleted.status, fbDeleted.errors ?? 'could not delete firebase account');
      }
    }

    const result = await authStoreOf(this.c.env).deleteAccount(userId);
    return Echo.Result(result);
  }
}
