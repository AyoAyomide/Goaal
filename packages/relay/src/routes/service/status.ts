import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class Status {
  constructor(readonly c: RouteContext) {}

  execute(): Response {
    return Echo.Passed({ message: 'service is up and running', status: 'ok', sockets: true, timestamp: new Date().toISOString() });
  }
}
