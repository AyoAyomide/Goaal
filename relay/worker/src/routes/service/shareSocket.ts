import type { RouteContext } from '../../types/_interface.ts';
import { roomOf } from '../../models/room/index.ts';

// Hands the WebSocket upgrade to the share's room, which checks the proof and membership.
export default class ShareSocket {
  constructor(readonly c: RouteContext) {}

  execute(): Promise<Response> {
    const { shareId, proof, memberId } = this.c.locals as Required<typeof this.c.locals>;
    const headers = new Headers({ upgrade: 'websocket', 'x-goaal-proof': proof ?? '', 'x-goaal-member': memberId });
    return roomOf(this.c.env, shareId).fetch(new Request('https://room/socket', { headers }));
  }
}
