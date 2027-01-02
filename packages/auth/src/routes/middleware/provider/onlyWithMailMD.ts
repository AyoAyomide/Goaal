import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// Email and password sign-in requires SMTP so users can confirm their address and reset passwords,
// and PBKDF2 requires a pepper. Node.js checks that at the start, but a Worker has no start.
export default (c: RouteContext): Response | void => {
  if (!c.locals.config.smtp) return Echo.Error(503, 'email sign-in is not configured: set SMTP_HOST and SMTP_FROM');
  if (c.locals.config.needsPepper) return Echo.Error(503, 'email sign-in is not configured: set PASSWORD_PEPPER');
};
