import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { publicKeysOf } from '../../models/account/keys.ts';

export default class Jwks {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const keys = await publicKeysOf(this.c.env);
    return Echo.Json(200, JSON.stringify({ keys }), 'public, max-age=60');
  }
}
