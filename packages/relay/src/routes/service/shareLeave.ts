import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { roomOf } from '../../models/room/index.ts';

export default class ShareLeave {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { shareId, memberId, proof, hostToken, memberToken } = this.c.locals as Required<typeof this.c.locals>;
    return Echo.Result(await roomOf(this.c.env, shareId).leave({ proof, memberId, hostToken, memberToken }));
  }
}
