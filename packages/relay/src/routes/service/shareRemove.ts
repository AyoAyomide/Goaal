import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { roomOf } from '../../models/room/index.ts';

// Host only: removes one member and closes their sockets.
export default class ShareRemove {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { shareId, memberId, proof, hostToken } = this.c.locals as Required<typeof this.c.locals>;
    return Echo.Result(await roomOf(this.c.env, shareId).remove({ proof, hostToken, memberId }));
  }
}
