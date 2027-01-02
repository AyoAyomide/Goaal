import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { hashToken, newToken } from '../../helpers/@crypto.ts';
import { roomOf } from '../../models/room/index.ts';
import { deletePayload, newPayloadRef, putPayload } from '../../models/goals/goalStore.ts';

export default class ShareCreate {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { env, locals } = this.c;
    const { shareId, memberId, payload, verifier } = locals as Required<typeof locals>;
    const room = roomOf(env, shareId);
    if (await room.has()) return Echo.Error(409, 'share already exists');
    const ref = newPayloadRef(shareId, 1);
    await putPayload(env, ref, payload);
    const hostToken = newToken();
    let result;
    try {
      result = await room.create({ shareId, verifier, hostTokenHash: await hashToken(hostToken), hostMemberId: memberId, ref });
    } catch (error) {
      await deletePayload(env, ref).catch(() => {});
      throw error;
    }
    if (result.status !== 200) {
      await deletePayload(env, ref);
      return Echo.Result(result);
    }
    // The host token is returned once and stored only as a hash.
    return Echo.Passed({ shareId, hostToken, version: 1 });
  }
}
