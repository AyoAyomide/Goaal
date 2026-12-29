import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class Jwks {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const keys = await authStoreOf(this.c.env).publicJwks();
    return Echo.Json(200, JSON.stringify({ keys }), 'public, max-age=300');
  }
}
