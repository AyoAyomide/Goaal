import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { authStoreOf } from '../../../models/account/index.ts';

// Counts this try for the email address. The service takes it back when the password was right.
export default async (c: RouteContext): Promise<Response | void> => {
  const allowed = await authStoreOf(c.env).startPasswordTry(c.locals.email!);
  if (allowed.status !== 200) return Echo.Result(allowed as { status: number; errors?: string; data?: Record<string, unknown> });
};
