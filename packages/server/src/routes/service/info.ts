import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { DEFAULT_MAX_FILE_BYTES } from '../../shared/attachments.ts';

export default class Info {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  execute(): Response {
    const { version, apiVersion, maxFileBytes = DEFAULT_MAX_FILE_BYTES } = this.c.env;
    return Echo.Passed({ app: 'goaal', version, apiVersion, maxFileBytes });
  }
}
