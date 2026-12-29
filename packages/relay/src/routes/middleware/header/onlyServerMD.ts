import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isServer } from '../../../helpers/@address.ts';

// With SERVER_ONLY=1, the relay is only for the Goaal server in the same Cloudflare account. Others can still end what
// they shared before.
export default (c: RouteContext) => {
  if (c.env.SERVER_ONLY === '1' && !isServer(c)) return Echo.Error(403, 'this relay is only for goals online, so use your own relay to share from a computer');
};
