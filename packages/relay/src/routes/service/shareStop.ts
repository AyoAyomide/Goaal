import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { roomOf } from '../../models/room/index.ts';

// Host only: ends the share and deletes every stored version.
export default class ShareStop {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { shareId, proof, hostToken } = this.c.locals as Required<typeof this.c.locals>;
    return Echo.Result(await roomOf(this.c.env, shareId).stop({ proof, hostToken }));
  }
}
