import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseDeleteAccount, firebaseLookupIdToken } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

const SIGN_IN_AGAIN = 'sign in again to delete this account, and send the new firebaseIdToken';

// Deletes the Firebase account, the goals on the Goaal server, and the Goaal account. Firebase comes first: it is the one
// that can refuse, and then nothing has happened yet. When its answer gets lost, the rest goes on, and the store asks it again.
export default class AccountDelete {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, userId, firebaseIdTokens } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);
    if (!config.serverUrl) return Echo.Error(503, 'SERVER_URL is not set, so the goals can not be deleted');

    if (config.firebase.configured) {
      const subjects = await store.subjectsOf(userId, PROVIDER.firebase);
      const tokens = new Map<string, string>();
      for (const token of subjects.length ? firebaseIdTokens : []) {
        const found = await firebaseLookupIdToken(config, token);
        if (found.data) tokens.set(found.data.subject, token);
        else if (found.status !== 401) return Echo.Error(found.status, found.errors);
      }
      // All of them, before the first one is deleted.
      if (subjects.some(subject => !tokens.has(subject))) return Echo.Error(401, SIGN_IN_AGAIN);
      await store.beginDeletion(userId, subjects.map(subject => tokens.get(subject)!));
      let isUnsure = false;
      for (const subject of subjects) {
        const deleted = await firebaseDeleteAccount(config, tokens.get(subject)!);
        // Once one may be gone, there is no way back.
        if (deleted.status === 502) isUnsure = true;
        if (isUnsure && deleted.status !== 200) continue;
        if (deleted.status !== 200) {
          await store.cancelDeletion(userId);
          return Echo.Error(deleted.status, deleted.status === 401 ? SIGN_IN_AGAIN : deleted.errors ?? 'could not delete firebase account');
        }
        await store.deletedAtFirebase(userId, subject, tokens.get(subject)!);
      }
    }

    return Echo.Result(await store.deleteAccount(userId));
  }
}
