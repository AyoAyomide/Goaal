import type { RouteContext } from '../../types/_interface.ts';
import { MAX_LABEL_LENGTH } from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliStart {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const rawLabel = typeof this.c.body.label === 'string' ? this.c.body.label.trim() : '';
    const label = (rawLabel || 'Goaal CLI').slice(0, MAX_LABEL_LENGTH);
    const result = await authStoreOf(this.c.env).startCliSession(label);
    return Echo.Result(result);
  }
}
