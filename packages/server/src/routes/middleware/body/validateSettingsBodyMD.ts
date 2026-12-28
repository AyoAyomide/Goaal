import type { Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

const check: Middleware = async (c, next) => {
  const { open } = c.var.body!;
  if (open !== 'local' && open !== 'hosted') return Echo.Error(400, 'open must be local or hosted.');
  await next();
};

export default check;
