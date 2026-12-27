import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { roomOf } from '../../models/room/index.ts';
import { deletePayload, newPayloadRef, putPayload } from '../../models/goals/goalStore.ts';

export default class ShareUpdate {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { env, ctx, locals } = this.c;
    const { shareId, memberId, baseVersion, payload, proof } = locals as Required<typeof locals>;
    const input = { proof, memberId, baseVersion };
    // A quick check first, so strangers cannot fill R2.
    const checked = await roomOf(env, shareId).canUpdate(input);
    if (checked.status !== 200) return Echo.Result(checked);
    // Write the new version first, then make it current in the room, then delete the old one.
    const ref = newPayloadRef(shareId, baseVersion + 1);
    await putPayload(env, ref, payload);
    const result = await roomOf(env, shareId).commit({ ...input, ref });
    ctx.waitUntil(deletePayload(env, result.discard));
    return Echo.Result(result);
  }
}
