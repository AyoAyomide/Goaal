import type { RouteContext } from '../../types/_interface.ts';
import { CLI_CODE_PATTERN, MAX_LABEL_LENGTH } from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliApprove {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { userCode, label } = this.c.body;
    const cleanCode = typeof userCode === 'string' ? userCode.trim().toUpperCase() : '';
    if (!CLI_CODE_PATTERN.test(cleanCode)) {
      return Echo.Error(400, 'valid userCode is required');
    }
    const cleanLabel = typeof label === 'string' && label.trim()
      ? label.trim().slice(0, MAX_LABEL_LENGTH)
      : undefined;

    const result = await authStoreOf(this.c.env).approveCliSession(this.c.locals.userId!, cleanCode, cleanLabel);
    return Echo.Result(result);
  }
}
