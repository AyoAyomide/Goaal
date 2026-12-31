import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { roomOf } from '../../models/room/index.ts';
import { readPayload } from '../../models/goals/goalStore.ts';

export default class ShareRead {
  constructor(readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { env, locals } = this.c;
    const { shareId, memberId, knownVersion, name, follow, proof } = locals as Required<typeof locals>;
    // An update can delete the object between the room's answer and the R2 read; ask again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await roomOf(env, shareId).read({ proof, memberId, knownVersion, name, follow });
      if (result.status !== 200) return Echo.Result(result);
      const version = Number(result.data!.version);
      const follows = result.data!.follows === true;
      if (!result.ref) return Echo.Passed({ version, payload: null, follows });
      const stored = await readPayload(env, result.ref);
      // The payload is passed through as stored, without parsing it again.
      if (stored) return Echo.Json(200, `{"code":200,"data":{"version":${version},"payload":${stored},"follows":${follows}},"success":true}`);
    }
    return Echo.Error(503, 'try again');
  }
}
