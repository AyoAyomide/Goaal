import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

export default ({ request }: RouteContext) => {
  if (request.headers.get('content-type') !== 'application/octet-stream') return Echo.Error(415, 'Send image bytes as application/octet-stream.');
};
